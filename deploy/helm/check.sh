#!/usr/bin/env bash
# The chart's checks, without a cluster. For each values file in ci/: `helm lint --strict`,
# `helm template`, and kubeconform on what it renders (kubeconform downloads Kubernetes' JSON schemas from its
# author's repository as it runs). Then each file in ci/fail/ must fail with the message on its `# expect:` line.
# Last, python/open-scheduler-app/tests/test_helm.py reads the rendered manifests and runs the app's own settings
# check on each container's environment. Usage: deploy/helm/check.sh (`just helm-check`); needs Docker and uv.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
# Pinned by tag and digest (the owner allowed both pulls on 2026-12-08).
helm_image=alpine/helm:4.3.2@sha256:a3b9d617c0c30a6c488cebb429c4ba83995a26dc2184599af5fd408a361b2e67
kubeconform_image=ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e
kube_version=1.29.0
release=open-scheduler
namespace=scheduler

rendered=$(mktemp -d)
trap 'rm -rf "$rendered"' EXIT

fail() {
    echo "helm-check: FAIL: $*" >&2
    exit 1
}

# Helm as the caller, with no network: rendering needs none, and `lookup` finds nothing without a cluster.
helm() {
    docker run --rm --network none --user "$(id -u):$(id -g)" \
        -e HELM_CACHE_HOME=/tmp/helm/cache -e HELM_CONFIG_HOME=/tmp/helm/config -e HELM_DATA_HOME=/tmp/helm/data \
        -v "$here:/helm:ro" -w /helm "$helm_image" "$@"
}

files=()
for values in "$here"/ci/*.yaml; do
    name=$(basename "$values" .yaml)
    helm lint --strict --kube-version "$kube_version" -f "ci/$name.yaml" open-scheduler >"$rendered/lint.txt" 2>&1 ||
        fail "helm lint with ci/$name.yaml: $(cat "$rendered/lint.txt")"
    helm template "$release" open-scheduler --namespace "$namespace" --kube-version "$kube_version" \
        -f "ci/$name.yaml" >"$rendered/$name.yaml" 2>"$rendered/error.txt" ||
        fail "helm template with ci/$name.yaml: $(cat "$rendered/error.txt")"
    files+=("/rendered/$name.yaml")
    echo "helm-check: ok: lint and template with ci/$name.yaml"
done

# A schema it couldn't download is asked for again, twice; a manifest it refuses is refused.
for try in 1 2 3; do
    if said=$(docker run --rm --user "$(id -u):$(id -g)" -v "$rendered:/rendered:ro" "$kubeconform_image" \
        -strict -summary -kubernetes-version "$kube_version" "${files[@]}" 2>&1); then
        echo "$said"
        break
    fi
    echo "$said"
    [[ $said == *"failed downloading schema"* && $said == *"Invalid: 0"* ]] ||
        fail "kubeconform refused a rendered manifest"
    ((try < 3)) || fail "kubeconform couldn't download its schemas"
    echo "helm-check: kubeconform couldn't download a schema: once more"
    sleep "${OS_HELM_WAIT:-10}"
done

for values in "$here"/ci/fail/*.yaml; do
    name=$(basename "$values")
    expected=$(sed -n 's/^# expect: //p' "$values" | head -1)
    [[ -n $expected ]] || fail "ci/fail/$name has no '# expect:' line"
    if helm template "$release" open-scheduler --namespace "$namespace" --kube-version "$kube_version" \
        -f "ci/fail/$name" >/dev/null 2>"$rendered/error.txt"; then
        fail "ci/fail/$name rendered, but should fail with: $expected"
    fi
    grep -qF -- "$expected" "$rendered/error.txt" ||
        fail "ci/fail/$name failed, but not with \"$expected\": $(cat "$rendered/error.txt")"
    echo "helm-check: ok: ci/fail/$name fails with \"$expected\""
done

(cd "$repo/python" && OS_HELM_RENDERED="$rendered" uv run pytest open-scheduler-app/tests/test_helm.py -p no:cacheprovider)
echo "helm-check: all passed"
