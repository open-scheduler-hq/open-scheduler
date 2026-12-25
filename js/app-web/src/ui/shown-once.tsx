/**
 * Something shown only once (a token, an invitation or reset link): read-only, selected on
 * focus, with "Copy"; when the clipboard refuses, the text is selected for the keyboard. It takes the focus when it
 * appears and with each new value, so it scrolls into view and its label is read out wherever the page shows it; a new
 * value starts without "Copied." (M1). It lives only in the component's state: never in storage, the history's state or
 * the address.
 */
import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import OutlinedInput from '@mui/material/OutlinedInput';
import Typography from '@mui/material/Typography';
import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

/** Codes and tokens: every sign as wide as the next, and 0 and O apart. */
export const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export function ShownOnce(props: { label: string; value: string; note: string }) {
  return (
    <Alert
      severity="info"
      icon={false}
      role="none"
      className="made-secret"
      sx={{ '& .MuiAlert-message': { flex: 1, minWidth: 0 }, '& input': { fontFamily: MONO } }}
    >
      <Typography sx={{ mb: 1.5 }}>{props.note}</Typography>
      <CopyField key={props.value} label={props.label} value={props.value} focus />
    </Alert>
  );
}

/** A read-only value with "Copy" (a redirect URI to give a provider, a link shown once); `focus`: it takes the focus. */
export function CopyField(props: { label: string; value: string; focus?: boolean }) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [status, setStatus] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it appears (ShownOnce keys it by its value).
  useEffect(() => {
    if (props.focus) field.current?.focus();
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
      setStatus(t('app.shownOnce.copied'));
    } catch {
      field.current?.focus();
      field.current?.select();
      setStatus(t('app.shownOnce.copyFailed'));
    }
  };
  return (
    <>
      <FormControl className="field">
        <InputLabel htmlFor={id}>{props.label}</InputLabel>
        <OutlinedInput
          id={id}
          inputRef={field}
          readOnly
          value={props.value}
          onFocus={(event) => event.currentTarget.select()}
        />
      </FormControl>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1 }}>
        <Button size="small" startIcon={<ContentCopyOutlined />} onClick={() => void copy()}>
          {t('app.shownOnce.copy')}
        </Button>
        <span role="status">{status}</span>
      </Box>
    </>
  );
}
