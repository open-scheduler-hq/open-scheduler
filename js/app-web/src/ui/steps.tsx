/**
 * The steps of something set up one after the other, the ones done ticked, the present one marked for all readers. On a
 * phone only the present one's name is written beside its number: three German names are wider than 320 px.
 */
import Step from '@mui/material/Step';
import StepLabel from '@mui/material/StepLabel';
import Stepper from '@mui/material/Stepper';

export function Steps(props: { label: string; steps: readonly string[]; current: number }) {
  return (
    <Stepper
      activeStep={props.current}
      aria-label={props.label}
      sx={{
        mb: 3,
        maxWidth: '44rem',
        // The number of a step to come is text too: MUI's grey for what is disabled is too pale behind it.
        '& .MuiStepIcon-root:not(.Mui-active, .Mui-completed)': { color: 'text.secondary' },
        '& .MuiStepIcon-text': { fill: 'var(--mui-palette-background-paper)' },
        // The first number stands under the page's title, not beside its edge.
        '& .MuiStep-root': { position: 'relative', '&:first-of-type': { pl: 0 } },
        // Still read out: out of sight as `.visually-hidden` is.
        '@media (max-width: 479.98px)': {
          '& .MuiStep-root:not([aria-current]) .MuiStepLabel-labelContainer': {
            position: 'absolute',
            width: '1px',
            height: '1px',
            overflow: 'hidden',
            clipPath: 'inset(50%)',
            whiteSpace: 'nowrap',
          },
          '& .MuiStep-root:not([aria-current]) .MuiStepLabel-iconContainer': { pr: 0 },
        },
      }}
    >
      {props.steps.map((step, index) => (
        <Step key={step} aria-current={index === props.current ? 'step' : undefined}>
          <StepLabel>{step}</StepLabel>
        </Step>
      ))}
    </Stepper>
  );
}
