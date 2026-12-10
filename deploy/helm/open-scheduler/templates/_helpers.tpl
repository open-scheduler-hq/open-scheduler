{{/* The chart's name, and the release's name for its objects (at most 63 characters, as Kubernetes' names). */}}
{{- define "open-scheduler.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "open-scheduler.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "open-scheduler.selectorLabels" -}}
app.kubernetes.io/name: {{ include "open-scheduler.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "open-scheduler.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "open-scheduler.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/* "true" with PostgreSQL (a database URL or a Secret holding one), "" with SQLite. */}}
{{- define "open-scheduler.postgres" -}}
{{- if or .Values.database.url .Values.database.existingSecret }}true{{ end }}
{{- end }}

{{/* Every rule across values, each with its own message (the schema checks the types). */}}
{{- define "open-scheduler.validate" -}}
{{- $postgres := include "open-scheduler.postgres" . }}
{{- if not .Values.publicUrl }}
{{- fail "publicUrl is required: the address people open, such as https://scheduler.example.com" }}
{{- end }}
{{- if and (not $postgres) (ne (int .Values.replicaCount) 1) }}
{{- fail "SQLite allows one web pod: set replicaCount to 1, or use PostgreSQL (database.existingSecret or database.url)" }}
{{- end }}
{{- if and (not $postgres) .Values.worker.enabled }}
{{- fail "worker.enabled needs PostgreSQL: with SQLite the web pod runs the jobs itself" }}
{{- end }}
{{- if and (not $postgres) .Values.migrations.job }}
{{- fail "migrations.job needs PostgreSQL: with SQLite the web pod migrates its own database as it starts" }}
{{- end }}
{{- if and .Values.database.url .Values.database.existingSecret }}
{{- fail "give database.url or database.existingSecret, not both" }}
{{- end }}
{{- if and .Values.migrations.job (or (not .Values.existingSecret) (not .Values.database.existingSecret)) }}
{{- fail "migrations.job runs before the chart's own Secret exists: give existingSecret and database.existingSecret" }}
{{- end }}
{{- if and .Values.existingSecret .Values.database.url (eq .Values.existingSecret (include "open-scheduler.fullname" .)) }}
{{- fail (printf "existingSecret %s is the Secret the chart makes for database.url, which would then hold only databaseUrl and lose secretKey: copy secretKey into a Secret of your own, or drop database.url and give database.existingSecret" .Values.existingSecret) }}
{{- end }}
{{- if and $postgres (eq (include "open-scheduler.filesKind" .) "local") (not .Values.files.persistence.existingClaim) }}
{{- fail "with PostgreSQL, pictures need a place every pod shares: set files.persistence.existingClaim (a ReadWriteMany claim), or files.kind to s3 or \"off\"" }}
{{- end }}
{{- /* The names the chart sets, or the image does; each with the value to use instead. */}}
{{- $address := "the pod listens on 8080, as its Service and probes expect" }}
{{- $database := "use database.existingSecret or database.url" }}
{{- $key := "put it in a Secret as secretKey, and name that Secret in existingSecret" }}
{{- $code := "put it in a Secret as setupCode, and name that Secret in existingSecret" }}
{{- $owned := dict
  "OPEN_SCHEDULER_HOST" $address "OPEN_SCHEDULER_PORT" $address
  "OPEN_SCHEDULER_DATA_DIR" "the data folder is /data: use persistence"
  "OPEN_SCHEDULER_DATABASE_URL" $database "OPEN_SCHEDULER_DATABASE_URL_FILE" $database
  "OPEN_SCHEDULER_DATABASE_URL_DEFAULT" $database
  "OPEN_SCHEDULER_PUBLIC_URL" "use publicUrl"
  "OPEN_SCHEDULER_SECRET_KEY" $key "OPEN_SCHEDULER_SECRET_KEY_FILE" $key
  "OPEN_SCHEDULER_SETUP_CODE" $code "OPEN_SCHEDULER_SETUP_CODE_FILE" $code
  "OPEN_SCHEDULER_FORWARDED_ALLOW_IPS" "use forwardedAllowIps"
  "OPEN_SCHEDULER_MIGRATE" "use migrations.job"
  "OPEN_SCHEDULER_RUN_JOBS" "use worker.enabled"
  "OPEN_SCHEDULER_FILES" "use files.kind"
  "OPEN_SCHEDULER_FILES_DIR" "pictures go in /data/files: use files.persistence.existingClaim" }}
{{- range $name := keys .Values.env | sortAlpha }}
{{- with get $owned $name }}
{{- fail (printf "env: %s is the chart's to set: %s" $name .) }}
{{- end }}
{{- end }}
{{- range $entry := .Values.extraEnv }}
{{- $name := toString $entry.name }}
{{- with get $owned $name }}
{{- fail (printf "extraEnv: %s is the chart's to set: %s" $name .) }}
{{- end }}
{{- end }}
{{- end }}

{{- define "open-scheduler.image" -}}
{{- printf "%s:%s" .Values.image.repository (.Values.image.tag | default .Chart.AppVersion) }}
{{- end }}

{{/* The Secret the chart makes: always without existingSecret (the key and the setup code), and with it only to hold
database.url. */}}
{{- define "open-scheduler.chartSecret" -}}
{{- if or (not .Values.existingSecret) .Values.database.url }}true{{ end }}
{{- end }}

{{/* One pod spec for the web pods, the worker and the Job; `role` is web, worker or migrate. */}}
{{- define "open-scheduler.pod" -}}
{{- $ := .root }}
{{- $role := .role }}
{{- $postgres := include "open-scheduler.postgres" $ }}
{{- $secrets := "/run/secrets/open-scheduler" }}
{{- with $.Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
# A Service named like the app would otherwise put OPEN_SCHEDULER_PORT=tcp://… into the environment.
enableServiceLinks: false
automountServiceAccountToken: false
terminationGracePeriodSeconds: {{ $.Values.terminationGracePeriodSeconds }}
{{- if eq $role "migrate" }}
restartPolicy: Never
{{- end }}
{{- with $.Values.podSecurityContext }}
securityContext:
  {{- toYaml . | nindent 2 }}
{{- end }}
containers:
  - name: {{ ternary "open-scheduler" $role (eq $role "web") }}
    image: {{ include "open-scheduler.image" $ | quote }}
    imagePullPolicy: {{ $.Values.image.pullPolicy }}
    args: ["app", {{ ternary "serve" $role (eq $role "web") | quote }}]
    {{- with $.Values.securityContext }}
    securityContext:
      {{- toYaml . | nindent 6 }}
    {{- end }}
    env:
      - name: OPEN_SCHEDULER_PUBLIC_URL
        value: {{ $.Values.publicUrl | quote }}
      - name: OPEN_SCHEDULER_SECRET_KEY_FILE
        value: {{ printf "%s/secretKey" $secrets }}
      - name: OPEN_SCHEDULER_SETUP_CODE_FILE
        value: {{ printf "%s/setupCode" $secrets }}
      {{- if $postgres }}
      - name: OPEN_SCHEDULER_DATABASE_URL_FILE
        value: {{ printf "%s/database-url" $secrets }}
      {{- end }}
      - name: OPEN_SCHEDULER_FILES
        value: {{ include "open-scheduler.filesKind" $ | quote }}
      {{- with $.Values.forwardedAllowIps }}
      - name: OPEN_SCHEDULER_FORWARDED_ALLOW_IPS
        value: {{ . | quote }}
      {{- end }}
      {{- if and $.Values.migrations.job (ne $role "migrate") }}
      - name: OPEN_SCHEDULER_MIGRATE
        value: "false"
      {{- end }}
      {{- if and $.Values.worker.enabled (eq $role "web") }}
      - name: OPEN_SCHEDULER_RUN_JOBS
        value: "false"
      {{- end }}
      {{- range $name, $value := $.Values.env }}
      - name: {{ $name }}
        value: {{ ternary $value ($value | toJson) (kindIs "string" $value) | quote }}
      {{- end }}
      {{- with $.Values.extraEnv }}
      {{- toYaml . | nindent 6 }}
      {{- end }}
    {{- if eq $role "web" }}
    ports:
      - name: http
        containerPort: 8080
        protocol: TCP
    startupProbe:
      httpGet:
        path: /readyz
        port: http
      periodSeconds: 5
      timeoutSeconds: 5
      failureThreshold: {{ div $.Values.startupSeconds 5 }}
    readinessProbe:
      httpGet:
        path: /readyz
        port: http
      periodSeconds: 10
      timeoutSeconds: 5
      failureThreshold: 3
    livenessProbe:
      httpGet:
        path: /healthz
        port: http
      periodSeconds: 10
      timeoutSeconds: 5
      failureThreshold: 6
    {{- end }}
    {{- with (eq $role "worker" | ternary $.Values.worker.resources $.Values.resources) }}
    resources:
      {{- toYaml . | nindent 6 }}
    {{- end }}
    volumeMounts:
      - name: data
        mountPath: /data
      {{- if $.Values.files.persistence.existingClaim }}
      - name: files
        mountPath: /data/files
      {{- end }}
      - name: tmp
        mountPath: /tmp
      - name: secrets
        mountPath: {{ $secrets }}
        readOnly: true
volumes:
  - name: data
    {{- if and (not $postgres) $.Values.persistence.enabled }}
    persistentVolumeClaim:
      claimName: {{ $.Values.persistence.existingClaim | default (printf "%s-data" (include "open-scheduler.fullname" $)) }}
    {{- else }}
    emptyDir: {}
    {{- end }}
  {{- with $.Values.files.persistence.existingClaim }}
  - name: files
    persistentVolumeClaim:
      claimName: {{ . }}
  {{- end }}
  - name: tmp
    emptyDir: {}
  - name: secrets
    projected:
      defaultMode: 0440
      sources:
        {{- if $.Values.existingSecret }}
        - secret:
            name: {{ $.Values.existingSecret }}
        {{- else }}
        - secret:
            name: {{ include "open-scheduler.fullname" $ }}
            items:
              - key: secretKey
                path: secretKey
              - key: setupCode
                path: setupCode
              {{- if $.Values.database.url }}
              - key: databaseUrl
                path: database-url
              {{- end }}
        {{- end }}
        {{- if $.Values.database.existingSecret }}
        - secret:
            name: {{ $.Values.database.existingSecret }}
            items:
              - key: {{ $.Values.database.existingSecretKey }}
                path: database-url
        {{- else if and $.Values.existingSecret $.Values.database.url }}
        - secret:
            name: {{ include "open-scheduler.fullname" $ }}
            items:
              - key: databaseUrl
                path: database-url
        {{- end }}
{{- with $.Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $.Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $.Values.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/* files.kind as a string: an unquoted `off` in a values file is YAML's false (review I6). */}}
{{- define "open-scheduler.filesKind" -}}
{{- if eq (kindOf .Values.files.kind) "bool" }}off{{ else }}{{ .Values.files.kind }}{{ end }}
{{- end }}
