/**
 * The inbox (`/o/:org/inbox`): the person's notices in their language and zone, 50 at a
 * time. Opening one marks it read and goes to its booking or series; a private one, or one whose subject is gone, is
 * only marked read. "Mark all as read" too; the bell then reads its count again. Its settings are a button away.
 */
import DoneAllOutlined from '@mui/icons-material/DoneAllOutlined';
import TuneOutlined from '@mui/icons-material/TuneOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem, Schemas } from '@open-scheduler/core';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useBookingDialog, useSeriesDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { noticesRead } from '../shell/bell';
import { Empty } from '../ui/empty';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Quote } from '../ui/quote';
import { timeAgo } from '../ui/when';

type NoticeItem = Schemas['NoticeItem'];

export const INBOX_PAGE = 50;

export function InboxPage() {
  const { t, tag, zone, translator } = useI18n();
  const { org = '' } = useParams();
  const { library } = useClients();
  const navigate = useNavigate();
  const [read, setRead] = useState<Set<string>>(new Set());
  const [allRead, setAllRead] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const paged = usePaged<NoticeItem>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/notices', {
          params: {
            query: {
              limit: INBOX_PAGE,
              locale: tag,
              time_zone: zone,
              ...(cursor ? { after: cursor } : {}),
            },
          },
          signal,
        }),
      ),
    [library, org, tag, zone],
  );

  const booking = useBookingDialog();
  const series = useSeriesDialog();
  const isUnread = (notice: NoticeItem) => !notice.read_at && !allRead && !read.has(notice.id);
  const mark = async (body: { ids: string[] } | { all: true }): Promise<boolean> => {
    setRefusal(null);
    try {
      await unwrap(library.POST('/v1/notices/read', { body: body as { ids: string[]; all?: boolean } }));
      noticesRead();
      return true;
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      return false;
    }
  };
  const open = async (notice: NoticeItem) => {
    if (isUnread(notice) && (await mark({ ids: [notice.id] }))) setRead((before) => new Set(before).add(notice.id));
    if (notice.level !== 'full') return;
    const base = `/o/${encodeURIComponent(org)}`;
    const id = encodeURIComponent(notice.subject_id);
    if (notice.subject_kind === 'workspace') return navigate(`${base}/w/${id}`); // it has no subject to show
    if (!notice.subject) return;
    (notice.subject_kind === 'series' ? series : booking).open(notice.subject_id);
  };
  const markAll = async () => {
    if (await mark({ all: true })) setAllRead(true);
  };

  const items = paged.items ?? [];
  return (
    <Page
      title={t('app.inbox.title')}
      actions={
        <>
          <Button
            component={Link}
            to={`/o/${encodeURIComponent(org)}/settings/notifications`}
            startIcon={<TuneOutlined />}
          >
            {t('app.shell.notificationSettings')}
          </Button>
          {items.length > 0 && (
            <Button startIcon={<DoneAllOutlined />} onClick={() => void markAll()}>
              {t('app.inbox.markAll')}
            </Button>
          )}
        </>
      }
    >
      {refusal && (
        <Box sx={{ mb: 2 }}>
          <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
        </Box>
      )}
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {items.length === 0 ? (
          <Empty title={t('app.inbox.none')} />
        ) : (
          <Card>
            <List disablePadding aria-label={t('app.inbox.title')}>
              {items.map((notice, index) => (
                <ListItem key={notice.id} disablePadding divider={index < items.length - 1}>
                  <Open component="button" type="button" onClick={() => void open(notice)}>
                    <InboxLine notice={notice} unread={isUnread(notice)} />
                  </Open>
                </ListItem>
              ))}
            </List>
          </Card>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}

/** The whole line is the button: a dot where it is unread, what it says, and when, which a phone has under it. */
const Open = styled(ListItemButton)(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '8px minmax(0, 1fr) auto',
  alignItems: 'start',
  gap: '2px 12px',
  width: '100%',
  padding: '14px 16px',
  border: 0,
  borderRadius: 0,
  font: 'inherit',
  color: 'inherit',
  textAlign: 'start',
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: '8px minmax(0, 1fr)', '& > time': { gridColumn: 2 } },
})) as typeof ListItemButton;

/** Its place stays when the line is read, so the text doesn't move. */
const Dot = styled('span')({ width: 8, height: 8, marginTop: 7, borderRadius: '50%' });

function InboxLine(props: { notice: NoticeItem; unread: boolean }) {
  const { t, tag, zone } = useI18n();
  const { notice, unread } = props;
  const { comment } = notice;
  // Most texts have a line for the comment, "Comment: Enjoy"; it's quoted only where they have none.
  const said = comment !== null && notice.lines.some((line) => line === comment || line.endsWith(` ${comment}`));
  return (
    <>
      <Dot sx={unread ? { backgroundColor: 'primary.main' } : {}} />
      <Box component="span" sx={{ display: 'grid', minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography component="span" variant="subtitle1" sx={{ fontWeight: unread ? 650 : 500 }}>
          {notice.title}
          {unread && <span className="visually-hidden"> {t('app.inbox.unread')}</span>}
        </Typography>
        {notice.lines.map((line) => (
          <span key={line}>{line}</span>
        ))}
        {comment && !said && <Quote>{comment}</Quote>}
        {notice.actor_name && (
          <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
            {notice.actor_name}
          </Typography>
        )}
      </Box>
      <Typography
        component="time"
        variant="body2"
        dateTime={notice.created_at}
        sx={{ color: 'text.secondary', lineHeight: '22px' }}
      >
        {timeAgo(notice.created_at, tag, zone)}
      </Typography>
    </>
  );
}
