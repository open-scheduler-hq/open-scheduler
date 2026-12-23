# Open Scheduler's Helm chart

Open Scheduler on Kubernetes 1.29 or later: the app's web pods, optionally a worker and a migration Job, with SQLite
in a volume or PostgreSQL. [The self-hosting
guide](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/self-hosting.md#kubernetes-helm) explains it
step by step; `values.yaml` describes every value.

From 0.1.0 on, each release publishes the chart to GHCR as an OCI chart, and it runs that release's image:

```sh
helm install scheduler oci://ghcr.io/open-scheduler-hq/charts/open-scheduler --version <version> \
  --namespace scheduler --create-namespace --set publicUrl=https://scheduler.example.com
kubectl -n scheduler get secret scheduler-open-scheduler -o jsonpath='{.data.setupCode}' | base64 -d; echo
```

`publicUrl` is required: the address people open. Open `https://scheduler.example.com/setup` and enter that code;
`helm install` prints the same commands with the release's names.

A version that isn't released yet installs from a checkout, `helm install scheduler deploy/helm/open-scheduler …`,
with an image you build (`just app-image`) and push to a registry the cluster can pull from. Add
`--set image.repository=registry.example.com/open-scheduler --set image.tag=…` to the install.

## SQLite or PostgreSQL

| | SQLite (the default) | PostgreSQL |
|---|---|---|
| Database | a file in the chart's claim (`persistence`), or `persistence.existingClaim` | `database.existingSecret` (a Secret holding the URL under `database.existingSecretKey`), or `database.url` |
| Web pods | exactly 1, replaced with `Recreate` | `replicaCount`, rolled |
| Jobs | in the web pod | in the web pods, or in a worker (`worker.enabled`) |
| Migrations | the web pod, as it starts | the web pods, or a Job before each install and upgrade (`migrations.job`) |
| Pictures (`files.kind`) | `local`, in the claim's `files` folder | `s3`, or `local` with `files.persistence.existingClaim`: a `ReadWriteMany` claim every pod mounts on `/data/files` |

**PostgreSQL needs an image with its driver.** The published image has none (psycopg is LGPL-3.0, which the project
never bundles). Build one with `docker build -f deploy/app/Dockerfile --build-arg EXTRAS=postgres -t
registry.example.com/open-scheduler:<version> .`, push it, and set `image.repository` and `image.tag`.

## Secrets

Without `existingSecret`, the chart makes a Secret holding the secret key (`secretKey`) and the setup code
(`setupCode`), and keeps both on every upgrade. Both it and the SQLite claim are kept after `helm uninstall`
(`helm.sh/resource-policy: keep`), so a reinstall finds its data and the key that reads it; delete them yourself to
delete the data.

Give your own Secret in `existingSecret` when the chart can't read the one it made: with `helm template`,
`--dry-run`, Argo CD, Flux or another GitOps tool, which would otherwise make a new key on every render, and the
app would refuse the database the old key sealed. It must hold:

| Key | Value |
|---|---|
| `secretKey` | at least 32 bytes: `openssl rand -base64 48` |
| `setupCode` | at least 16 digits and letters A–Z but U: `openssl rand -hex 10` |
| any other | becomes a file in `/run/secrets/open-scheduler/`, for a setting ending in `_FILE` in `env` |

```sh
kubectl -n scheduler create secret generic scheduler-secrets \
  --from-literal=secretKey="$(openssl rand -base64 48)" --from-literal=setupCode="$(openssl rand -hex 10)" \
  --from-literal=smtpPassword='…'
```

```yaml
existingSecret: scheduler-secrets
env:
  OPEN_SCHEDULER_SMTP_HOST: smtp.example.com
  OPEN_SCHEDULER_SMTP_FROM: Scheduler <scheduler@example.com>
  OPEN_SCHEDULER_SMTP_USERNAME: scheduler@example.com
  OPEN_SCHEDULER_SMTP_PASSWORD_FILE: /run/secrets/open-scheduler/smtpPassword
```

The app reads its secrets when it starts. After you change what a Secret holds (your `existingSecret`, or
`database.url`, which the chart's own Secret holds), restart the pods so they read it again:
`kubectl -n scheduler rollout restart deployment -l app.kubernetes.io/instance=<release>`.

The pods read every secret from files (`OPEN_SCHEDULER_SECRET_KEY_FILE`, `…_SETUP_CODE_FILE`,
`…_DATABASE_URL_FILE`), never from `env` values, so `kubectl describe` shows none of them.

**An installation that's already running** has its key in the chart's Secret. Copy that key into yours, never a new
one, or the app refuses the database the old key sealed:

```sh
kubectl -n scheduler create secret generic scheduler-secrets \
  --from-literal=secretKey="$(kubectl -n scheduler get secret scheduler-open-scheduler \
    -o jsonpath='{.data.secretKey}' | base64 -d)" \
  --from-literal=setupCode="$(kubectl -n scheduler get secret scheduler-open-scheduler \
    -o jsonpath='{.data.setupCode}' | base64 -d)"
```

Name a Secret of your own here, not the chart's: with `database.url` the chart rewrites its Secret to hold the URL
alone, so it refuses `existingSecret` set to its own Secret's name.

`migrations.job` runs before anything the chart makes exists, so it needs both `existingSecret` and
`database.existingSecret`.

## Pictures

`files.kind` is `local` (the default), `s3` or `"off"`. With PostgreSQL the pods must all see the same pictures, so the
chart refuses `local` without `files.persistence.existingClaim`. For a bucket, put its name and endpoint in `env` and
its keys in `existingSecret` as files:

```yaml
files:
  kind: s3
env:
  OPEN_SCHEDULER_S3_BUCKET: scheduler-pictures
  OPEN_SCHEDULER_S3_ENDPOINT_URL: https://s3.example.com
  OPEN_SCHEDULER_S3_ACCESS_KEY_ID_FILE: /run/secrets/open-scheduler/s3AccessKeyId
  OPEN_SCHEDULER_S3_SECRET_ACCESS_KEY_FILE: /run/secrets/open-scheduler/s3SecretAccessKey
```

A picture is at most 5 MiB (`OPEN_SCHEDULER_MAX_FILE_BYTES`): let the ingress pass that much, such as ingress-nginx's
annotation `nginx.ingress.kubernetes.io/proxy-body-size: 6m`.

## Behind an ingress

Set `ingress.enabled`, `ingress.className`, `ingress.hosts` and `ingress.tls`, and `forwardedAllowIps` to the ingress
pods' addresses or their network (such as `10.0.0.0/8`): without it the app sees every person at the ingress's
address, and they all share its sign-in limits.

## The pods

Every pod runs as uid 10001 with a read-only root filesystem, no capabilities, `RuntimeDefault` seccomp, no service
account token and no service links (a Service named `open-scheduler` would otherwise put `OPEN_SCHEDULER_PORT=tcp://…`
into the environment, which the app refuses). On platforms that choose the uid themselves, such as OpenShift, clear
the ids: Helm merges your values into the chart's, so `podSecurityContext: {}` would keep them, but a `null` removes a
key:

```yaml
podSecurityContext:
  runAsUser: null
  runAsGroup: null
  fsGroup: null
```

`runAsNonRoot` and the seccomp profile stay, as OpenShift's `restricted-v2` allows; `securityContext` (the container's)
sets no ids.

## Checks

`just helm-check` (`deploy/helm/check.sh`) lints and renders the chart for each file in `deploy/helm/ci/`, validates
the manifests with kubeconform, checks that each file in `deploy/helm/ci/fail/` fails with its message, and runs the
app's own settings check on every pod's environment. It needs Docker, not a cluster.
