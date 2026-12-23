/**
 * The inbox (`/o/:org/inbox`): the person's notices in their language and zone, 50 at a
 * time. Opening one marks it read and goes to its booking or series; a private one, or one whose subject is gone, is
 * only marked read. "Mark all as read" too; the bell then reads its count again.
 */
import type { Problem, Schemas } from '@open-scheduler/core';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { noticesRead } from '../shell/bell';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { timeAgo } from '../ui/when';

type Notice = Schemas['NoticeItem'];

export const INBOX_PAGE = 50;

export function InboxPage() {
  const { t, tag, zone, translator } = useI18n();
  const { org = '' } = useParams();
  const { library } = useClients();
  const navigate = useNavigate();
  const [read, setRead] = useState<Set<string>>(new Set());
  const [allRead, setAllRead] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const paged = usePaged<Notice>(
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
  const open = async (notice: Notice) => {
    const unread = !notice.read_at && !allRead && !read.has(notice.id);
    if (unread && (await mark({ ids: [notice.id] }))) setRead((before) => new Set(before).add(notice.id));
    if (notice.level !== 'full') return;
    const base = `/o/${encodeURIComponent(org)}`;
    const id = encodeURIComponent(notice.subject_id);
    if (notice.subject_kind === 'workspace') return navigate(`${base}/w/${id}`); // it has no subject to show
    if (!notice.subject) return;
    navigate(notice.subject_kind === 'series' ? `${base}/series/${id}` : `${base}/bookings/${id}`);
  };
  const markAll = async () => {
    if (await mark({ all: true })) setAllRead(true);
  };

  const items = paged.items ?? [];
  return (
    <Page title={t('app.inbox.title')}>
      {items.length > 0 && (
        <p className="actions">
          <button type="button" className="button" onClick={() => void markAll()}>
            {t('app.inbox.markAll')}
          </button>
        </p>
      )}
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {items.length === 0 ? (
          <p>{t('app.inbox.none')}</p>
        ) : (
          <ul className="inbox">
            {items.map((notice) => {
              const unread = !notice.read_at && !allRead && !read.has(notice.id);
              return (
                <li key={notice.id} className={unread ? 'inbox-item unread' : 'inbox-item'}>
                  <button type="button" className="inbox-open" onClick={() => void open(notice)}>
                    <span className="inbox-title">
                      {notice.title}
                      {unread && <span className="inbox-unread"> {t('app.inbox.unread')}</span>}
                    </span>
                    {notice.lines.map((line) => (
                      <span key={line} className="inbox-line">
                        {line}
                      </span>
                    ))}
                    <span className="inbox-meta">
                      {notice.actor_name && <span>{notice.actor_name}</span>}
                      <time dateTime={notice.created_at}>{timeAgo(notice.created_at, tag, zone)}</time>
                    </span>
                    {notice.comment && <span className="inbox-comment">{notice.comment}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}
