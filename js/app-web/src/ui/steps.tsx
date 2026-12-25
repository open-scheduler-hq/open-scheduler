/** The steps of something set up one after the other, the ones done ticked, the present one marked for all readers. */
import Step from '@mui/material/Step';
import StepLabel from '@mui/material/StepLabel';
import Stepper from '@mui/material/Stepper';

export function Steps(props: { label: string; steps: readonly string[]; current: number }) {
  return (
    <Stepper
      activeStep={props.current}
      aria-label={props.label}
      // Three words beside each other fit a phone of 320 px without the lines between them.
      sx={{
        mb: 3,
        maxWidth: '44rem',
        // The number of a step to come is text too: MUI's grey for what is disabled is too pale behind it.
        '& .MuiStepIcon-root:not(.Mui-active, .Mui-completed)': { color: 'text.secondary' },
        '& .MuiStepIcon-text': { fill: 'var(--mui-palette-background-paper)' },
        '@media (max-width: 479.98px)': { '& .MuiStepConnector-root': { display: 'none' } },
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
