/** A template in a list: its numbers and what it is for, and the way to a plan from it (M12 spec §4.5). */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { RowActions } from '../../admin/list';
import { useI18n } from '../../i18n/provider';
import { EntryText, Rows } from '../../reads/rows';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { LongText } from '../../ui/long-text';
import { BLANK, type PlanTemplate, useTemplates } from './data';
import { useTemplateFacts } from './template-facts';

/** The address of New plan with a template chosen, for a `Link`. */
type Start = { to: string; state?: unknown };

export function TemplateRow(props: {
  template: PlanTemplate;
  /** Its name's heading, by what it stands under. */
  heading: 'h2' | 'h3';
  start: Start;
  /** What else can be done with it. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const factsOf = useTemplateFacts();
  const { template } = props;
  return (
    <li data-row={template.id}>
      <EntryText>
        <Typography variant="subtitle1" component={props.heading} sx={{ overflowWrap: 'anywhere' }}>
          {template.name}
        </Typography>
        <Hint>{factsOf(template)}</Hint>
        {template.description && (
          <Box sx={{ maxWidth: '44rem' }}>
            <LongText>{template.description}</LongText>
          </Box>
        )}
      </EntryText>
      <RowActions name={template.name}>
        <Button
          component={Link}
          {...props.start}
          aria-label={t('app.gantt.templates.newFrom', { name: template.name })}
        >
          {t('app.gantt.plans.new')}
        </Button>
        {props.children}
      </RowActions>
    </li>
  );
}

/** All templates to start the first plan from, where there is no plan yet. */
export function FirstTemplates(props: { workspace: string; startOf(id: string): Start }) {
  const { t } = useI18n();
  const templates = useTemplates(props.workspace);
  return (
    <Box sx={{ mt: 2 }}>
      <Loaded
        loading={templates.loading}
        problem={templates.problem}
        reload={templates.reload}
        unread={t('app.gantt.templates.unread')}
      >
        <Rows>
          {templates.data
            ?.filter((each) => each.id !== BLANK && !each.broken)
            .map((template) => (
              <TemplateRow key={template.id} heading="h2" template={template} start={props.startOf(template.id)} />
            ))}
        </Rows>
      </Loaded>
    </Box>
  );
}
