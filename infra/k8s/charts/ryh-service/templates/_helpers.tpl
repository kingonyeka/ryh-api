{{- define "ryh.name" -}}
{{- required "service.name is required" .Values.service.name }}-service
{{- end -}}

{{- define "ryh.labels" -}}
app.kubernetes.io/name: {{ include "ryh.name" . }}
app.kubernetes.io/part-of: reclaim-your-health
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Values.image.tag | quote }}
{{- end -}}

{{- define "ryh.selector" -}}
app.kubernetes.io/name: {{ include "ryh.name" . }}
{{- end -}}
