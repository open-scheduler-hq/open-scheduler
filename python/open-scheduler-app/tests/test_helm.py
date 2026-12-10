"""The Helm chart's rendered manifests (part I plan, decisions 6 and 7): `deploy/helm/check.sh` renders the chart for
each values file in `deploy/helm/ci/` into `$OS_HELM_RENDERED/<name>.yaml`, and this test reads them. Skipped without
the variable (`just helm-check` sets it); a missing rendered file fails. No cluster: the environment each container
would get is checked by the app's own `read_app_settings`, with each `…_FILE` pointing at its value."""

import base64
import os
import re
from pathlib import Path
from typing import Any

import pytest
import yaml

from open_scheduler_app.settings import read_app_settings

RENDERED = os.environ.get("OS_HELM_RENDERED")
pytestmark = pytest.mark.skipif(not RENDERED, reason="OS_HELM_RENDERED is not set: run just helm-check")

SECRETS_DIR = "/run/secrets/open-scheduler"
IMAGE_ENV = {"OPEN_SCHEDULER_HOST": "0.0.0.0", "OPEN_SCHEDULER_DATA_DIR": "/data"}  # deploy/app/Dockerfile
# What an existing Secret holds, in the shapes the chart's README documents.
STAND_INS = {
    "secretKey": "k" * 48,
    "setupCode": "ABCDEFGH23456789JKMN",
    "databaseUrl": "postgresql+psycopg://open_scheduler:s3cret@db.invalid:5432/open_scheduler",
    "smtpPassword": "mail-password",
    "s3AccessKeyId": "AKIAEXAMPLE",
    "s3SecretAccessKey": "s3-secret-key",
}
SECRET_ENV = (
    "SECRET_KEY",
    "SECRET_KEY_OLD",
    "SETUP_CODE",
    "DATABASE_URL",
    "SMTP_PASSWORD",
    "OIDC_PROVIDERS",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
)
PODS = ("Deployment", "Job")


def rendered(name: str) -> list[dict[str, Any]]:
    assert RENDERED is not None
    path = Path(RENDERED) / f"{name}.yaml"
    assert path.is_file(), f"{path} wasn't rendered"
    return [document for document in yaml.safe_load_all(path.read_text(encoding="utf-8")) if document]


def of(documents: list[dict[str, Any]], kind: str, component: str | None = None) -> list[dict[str, Any]]:
    return [
        document
        for document in documents
        if document["kind"] == kind
        and (component is None or document["metadata"]["labels"].get("app.kubernetes.io/component") == component)
    ]


def one(documents: list[dict[str, Any]], kind: str, component: str | None = None) -> dict[str, Any]:
    found = of(documents, kind, component)
    assert len(found) == 1, (kind, component, [document["metadata"]["name"] for document in found])
    return found[0]


def pod(workload: dict[str, Any]) -> dict[str, Any]:
    return workload["spec"]["template"]["spec"]


def container(workload: dict[str, Any]) -> dict[str, Any]:
    containers = pod(workload)["containers"]
    assert len(containers) == 1
    return containers[0]


def env(workload: dict[str, Any]) -> dict[str, str]:
    entries = container(workload).get("env", [])
    assert all("valueFrom" not in entry for entry in entries), "a secret reaches a pod as a file, never as a value"
    return {entry["name"]: str(entry["value"]) for entry in entries}


def workloads(documents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [document for document in documents if document["kind"] in PODS]


def annotations(document: dict[str, Any]) -> dict[str, str]:
    return document["metadata"].get("annotations") or {}


ALL = ["sqlite", "postgres", "postgres-job", "existing-secret"]


def test_sqlite_runs_one_pod_that_is_replaced_not_rolled() -> None:
    documents = rendered("sqlite")
    web = one(documents, "Deployment", "web")
    assert web["spec"]["replicas"] == 1
    assert web["spec"]["strategy"] == {"type": "Recreate"}
    assert of(documents, "Deployment", "worker") == [] and of(documents, "Job") == []
    claim = one(documents, "PersistentVolumeClaim")
    assert annotations(claim)["helm.sh/resource-policy"] == "keep"
    data = next(volume for volume in pod(web)["volumes"] if volume["name"] == "data")
    assert data["persistentVolumeClaim"]["claimName"] == claim["metadata"]["name"]
    assert "OPEN_SCHEDULER_RUN_JOBS" not in env(web) and "OPEN_SCHEDULER_MIGRATE" not in env(web)


def test_postgresql_runs_replicas_and_a_worker_and_the_web_pods_leave_the_jobs_to_it() -> None:
    documents = rendered("postgres")
    web = one(documents, "Deployment", "web")
    worker = one(documents, "Deployment", "worker")
    assert web["spec"]["replicas"] == 2
    assert web["spec"]["strategy"]["type"] == "RollingUpdate"
    assert env(web)["OPEN_SCHEDULER_RUN_JOBS"] == "false"
    assert "OPEN_SCHEDULER_RUN_JOBS" not in env(worker)
    assert container(worker)["args"] == ["app", "worker"]
    assert of(documents, "PersistentVolumeClaim") == []
    for workload in (web, worker):
        data = next(volume for volume in pod(workload)["volumes"] if volume["name"] == "data")
        assert data == {"name": "data", "emptyDir": {}}
        assert env(workload)["OPEN_SCHEDULER_DATABASE_URL_FILE"] == f"{SECRETS_DIR}/database-url"
    assert "databaseUrl" in one(documents, "Secret")["data"]


def test_the_migration_job_is_a_hook_and_the_pods_leave_migrating_to_it() -> None:
    documents = rendered("postgres-job")
    job = one(documents, "Job", "migrate")
    assert annotations(job)["helm.sh/hook"] == "pre-install,pre-upgrade"
    assert annotations(job)["helm.sh/hook-weight"] == "0"
    assert annotations(job)["helm.sh/hook-delete-policy"] == "before-hook-creation,hook-succeeded"
    assert job["spec"]["backoffLimit"] == 1
    assert container(job)["args"] == ["app", "migrate"]
    assert pod(job)["restartPolicy"] == "Never"
    assert "OPEN_SCHEDULER_MIGRATE" not in env(job)
    for component in ("web", "worker"):
        assert env(one(documents, "Deployment", component))["OPEN_SCHEDULER_MIGRATE"] == "false"
    assert of(documents, "Secret") == []  # the Job runs before any Secret the chart would make: existing ones only


@pytest.mark.parametrize("name", ALL)
def test_every_pod_has_the_same_environment_but_its_role(name: str) -> None:
    roles = {"OPEN_SCHEDULER_MIGRATE", "OPEN_SCHEDULER_RUN_JOBS"}
    environments = [
        {key: value for key, value in env(workload).items() if key not in roles}
        for workload in workloads(rendered(name))
    ]
    assert environments and all(environment == environments[0] for environment in environments)
    mounts = [container(workload)["volumeMounts"] for workload in workloads(rendered(name))]
    assert all(mount == mounts[0] for mount in mounts)


@pytest.mark.parametrize("name", ALL)
def test_every_pod_is_hardened_and_gets_no_service_links(name: str) -> None:
    for workload in workloads(rendered(name)):
        spec = pod(workload)
        assert spec["enableServiceLinks"] is False  # else OPEN_SCHEDULER_PORT=tcp://… from the Service
        assert spec["automountServiceAccountToken"] is False
        assert spec["terminationGracePeriodSeconds"] == 75
        assert spec["securityContext"] == {
            "runAsNonRoot": True,
            "runAsUser": 10001,
            "runAsGroup": 10001,
            "fsGroup": 10001,
            "seccompProfile": {"type": "RuntimeDefault"},
        }
        assert container(workload)["securityContext"] == {
            "readOnlyRootFilesystem": True,
            "allowPrivilegeEscalation": False,
            "capabilities": {"drop": ["ALL"]},
        }
        mounts = {mount["mountPath"]: mount for mount in container(workload)["volumeMounts"]}
        assert set(mounts) - {"/data/files"} == {"/data", "/tmp", SECRETS_DIR}
        assert mounts[SECRETS_DIR]["readOnly"] is True
        volumes = {volume["name"]: volume for volume in spec["volumes"]}
        assert volumes[mounts["/tmp"]["name"]] == {"name": mounts["/tmp"]["name"], "emptyDir": {}}
        assert "projected" in volumes[mounts[SECRETS_DIR]["name"]]


def test_the_web_pods_are_probed_and_the_worker_isnt() -> None:
    documents = rendered("postgres")
    web = container(one(documents, "Deployment", "web"))
    assert web["startupProbe"]["httpGet"]["path"] == "/readyz"
    assert web["startupProbe"]["periodSeconds"] == 5
    assert web["startupProbe"]["failureThreshold"] == 60  # startupSeconds 300
    assert web["readinessProbe"]["httpGet"]["path"] == "/readyz"
    assert web["livenessProbe"]["httpGet"]["path"] == "/healthz"
    # /readyz asks the database: the default second is too short on a loaded node (the M7 part I review).
    for probe in ("startupProbe", "readinessProbe", "livenessProbe"):
        assert web[probe]["timeoutSeconds"] == 5, probe
    worker = container(one(documents, "Deployment", "worker"))
    assert not {"startupProbe", "readinessProbe", "livenessProbe"} & set(worker)


def test_the_chart_s_secret_is_kept_and_never_a_hook() -> None:
    secret = one(rendered("sqlite"), "Secret")
    assert annotations(secret)["helm.sh/resource-policy"] == "keep"
    assert "helm.sh/hook" not in annotations(secret)
    values = {key: base64.b64decode(value).decode() for key, value in secret["data"].items()}
    assert set(values) == {"secretKey", "setupCode"}
    assert re.fullmatch(r"[A-Za-z0-9]{48}", values["secretKey"])
    assert re.fullmatch(r"[0-9A-F]{20}", values["setupCode"])  # Crockford's base32 reads hex digits as they are


@pytest.mark.parametrize("name", ALL)
def test_no_secret_value_outside_the_secret(name: str) -> None:
    documents = rendered(name)
    values = [
        base64.b64decode(value).decode() for secret in of(documents, "Secret") for value in secret["data"].values()
    ]
    for document in documents:
        if document["kind"] == "Secret":
            continue
        text = yaml.safe_dump(document)
        assert not [value for value in values if value in text], document["metadata"]["name"]
    for workload in workloads(documents):
        given = env(workload)
        assert not [f"OPEN_SCHEDULER_{key}" for key in SECRET_ENV if f"OPEN_SCHEDULER_{key}" in given]
    assert of(documents, "ConfigMap") == []


def test_existing_secrets_are_projected_whole() -> None:
    documents = rendered("postgres-job")
    projected = next(
        volume["projected"]["sources"]
        for volume in pod(one(documents, "Deployment", "web"))["volumes"]
        if "projected" in volume
    )
    names = {source["secret"]["name"] for source in projected}
    assert names == {"scheduler-secrets", "scheduler-database"}
    database = next(source["secret"] for source in projected if source["secret"]["name"] == "scheduler-database")
    assert database["items"] == [{"key": "url", "path": "database-url"}]
    whole = next(source["secret"] for source in projected if source["secret"]["name"] == "scheduler-secrets")
    assert "items" not in whole


def test_the_ingress_has_tls_and_its_proxy_is_trusted() -> None:
    documents = rendered("existing-secret")
    ingress = one(documents, "Ingress")
    assert ingress["spec"]["tls"] == [{"hosts": ["scheduler.example.com"], "secretName": "scheduler-tls"}]
    assert ingress["spec"]["ingressClassName"] == "nginx"
    rule = ingress["spec"]["rules"][0]
    assert rule["host"] == "scheduler.example.com"
    backend = rule["http"]["paths"][0]["backend"]["service"]
    assert backend["name"] == one(documents, "Service")["metadata"]["name"] and backend["port"]["number"] == 8080
    assert env(one(documents, "Deployment", "web"))["OPEN_SCHEDULER_FORWARDED_ALLOW_IPS"] == "10.0.0.0/8"


# What the existing Secrets in ci/ hold, by name: the keys the chart's README documents, and the database's.
EXISTING = {
    "scheduler-secrets": {
        key: STAND_INS[key] for key in ("secretKey", "setupCode", "smtpPassword", "s3AccessKeyId", "s3SecretAccessKey")
    },
    "scheduler-database": {"url": STAND_INS["databaseUrl"]},
}


def mounted_files(documents: list[dict[str, Any]], workload: dict[str, Any]) -> dict[str, str]:
    """The files the pod finds in /run/secrets/open-scheduler, from its projected volume's sources: each item's path,
    or every key of a Secret projected whole; the values from the rendered Secret, or an existing one's stand-ins."""
    mounts = {mount["mountPath"]: mount["name"] for mount in container(workload)["volumeMounts"]}
    volume = next(volume for volume in pod(workload)["volumes"] if volume["name"] == mounts[SECRETS_DIR])
    mode = volume["projected"].get("defaultMode", 0o644)
    assert mode & 0o040, f"{oct(mode)}: the group (fsGroup 10001) can't read the secrets"
    assert pod(workload)["securityContext"]["fsGroup"] == 10001
    chart = {
        secret["metadata"]["name"]: {key: base64.b64decode(value).decode() for key, value in secret["data"].items()}
        for secret in of(documents, "Secret")
    }
    files: dict[str, str] = {}
    for source in volume["projected"]["sources"]:
        name = source["secret"]["name"]
        data = chart.get(name) or EXISTING[name]
        items = source["secret"].get("items")
        for key, path in ((item["key"], item["path"]) for item in items) if items else ((key, key) for key in data):
            assert key in data, (name, key)
            assert path not in files, f"two sources project {path}"
            files[path] = data[key]
    return files


@pytest.mark.parametrize("name", ALL)
def test_each_pod_s_environment_is_one_the_app_accepts(name: str, tmp_path: Path) -> None:
    """Each `…_FILE` must name a file the projected volume holds (the M7 part I review: dropping an item, renaming a
    path or an unreadable mode passed before), and the app's own reader must accept the environment with them."""
    documents = rendered(name)
    for workload in workloads(documents):
        files = mounted_files(documents, workload)
        folder = tmp_path / workload["metadata"]["name"]
        folder.mkdir()
        environ = {**IMAGE_ENV, **env(workload)}
        for key, value in list(environ.items()):
            if key.endswith("_FILE"):
                assert value.startswith(f"{SECRETS_DIR}/"), (key, value)
                file = value.removeprefix(f"{SECRETS_DIR}/")
                assert file in files, f"{key} names {file}, which the volume doesn't hold: {sorted(files)}"
                (folder / file).write_text(files[file], encoding="utf-8")
                environ[key] = str(folder / file)
        settings, _ = read_app_settings(environ)  # SettingsError names every problem
        assert settings.public_url == "https://scheduler.example.com", workload["metadata"]["name"]


# --- pictures (M8 part E) ---------------------------------------------------------------------------------------------


def test_with_sqlite_pictures_go_in_the_data_volume() -> None:
    for workload in workloads(rendered("sqlite")):
        assert env(workload)["OPEN_SCHEDULER_FILES"] == "local"
        assert "/data/files" not in {mount["mountPath"] for mount in container(workload)["volumeMounts"]}


def test_with_postgresql_every_pod_mounts_the_shared_claim_for_pictures() -> None:
    documents = rendered("postgres")
    for workload in workloads(documents):
        assert env(workload)["OPEN_SCHEDULER_FILES"] == "local"
        mounts = {mount["mountPath"]: mount["name"] for mount in container(workload)["volumeMounts"]}
        volume = next(volume for volume in pod(workload)["volumes"] if volume["name"] == mounts["/data/files"])
        assert volume["persistentVolumeClaim"] == {"claimName": "scheduler-pictures"}
    assert len(workloads(documents)) == 2  # the web pods and the worker


def test_pictures_in_s3_take_their_keys_as_files() -> None:
    for workload in workloads(rendered("postgres-job")):
        given = env(workload)
        assert given["OPEN_SCHEDULER_FILES"] == "s3"
        assert given["OPEN_SCHEDULER_S3_SECRET_ACCESS_KEY_FILE"] == f"{SECRETS_DIR}/s3SecretAccessKey"
        assert "/data/files" not in {mount["mountPath"] for mount in container(workload)["volumeMounts"]}


def test_pictures_off_unquoted_is_off() -> None:
    """Review I6: `kind: off` in a values file is YAML's false; the chart reads it as `off`, as `--set` gives it."""
    for workload in workloads(rendered("files-off")):
        assert env(workload)["OPEN_SCHEDULER_FILES"] == "off"
