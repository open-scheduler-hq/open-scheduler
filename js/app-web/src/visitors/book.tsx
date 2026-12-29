/**
 * `/book#link=…` (M10 spec §6.5): somebody without an account books an item, or asks for it. A link to one item shows
 * it with its times and the form; a link to a category shows what is free at a time, each item with the form in a
 * dialog. Where emails go out, the address is confirmed before anything is booked ("Check your email"); without them
 * the page goes on to the visitor's own page, whose address is the only way back.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { browserZone, type Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { components } from '../api/products-schema';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import type { Times } from '../products/equipment/book';
import { CountField, PlaceLine } from '../products/equipment/parts';
import { useClients, useSession } from '../session/session';
import { Form } from '../ui/form';
import { FormDialog } from '../ui/form-dialog';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';
import { formatWhen } from '../ui/when';
import { useAddressCode } from './codes';
import { lengthText } from './lengths';
import { type Contact, ContactFields, contactOf, Kept, Small, Stretches, TimeFields, VisitorPicture } from './parts';
import { firstTimes, fits, inStretch, type LinkShown, nextToLookAt, pickedSpan, startPicked } from './times';
import { issueLines, plainly, VisitorWords } from './words';

type FreeItem = components['schemas']['FreeItem'];
type FreeItems = components['schemas']['FreeItems'];

/** How long the times stand still before the server is asked about them. */
const SETTLED = 300;

export function Book() {
  const code = useAddressCode('link');
  return (
    <VisitorWords>
      {code ? (
        <Opened key={code} code={code} />
      ) : (
        <NoPage title="app.visitor.book.gone" text="app.visitor.book.goneText" />
      )}
    </VisitorWords>
  );
}

/** Nothing at the address: a link switched off or replaced, a page whose data was deleted. */
export function NoPage(props: { title: string; text: string }) {
  const { t } = useI18n();
  return (
    <Page card title={t(props.title)}>
      <p>{t(props.text)}</p>
    </Page>
  );
}

/** Before the answer: that it's loading, or that it couldn't be read. */
export function Waiting(props: { title: string; loading: boolean; problem: Problem | null; reload(): void }) {
  const { t } = useI18n();
  return (
    <Page card title={t(props.title)}>
      <Loaded loading={props.loading} problem={props.problem} reload={props.reload}>
        {null}
      </Loaded>
    </Page>
  );
}

/** The link was switched off, ended or replaced, or this item isn't one of its any more. */
const isGone = (problem: Problem | null) => problem?.code === 'products.link_gone';

/** Calls `onGone` when the server says so of a link whose page is open. */
function useGone(problem: Problem | null, onGone: () => void) {
  const gone = isGone(problem);
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
}

function Opened(props: { code: string }) {
  const { code } = props;
  const { visitors } = useClients();
  const link = useApi(
    (signal) => unwrap(visitors.POST('/v1/plugins/products/visitors/link', { body: { link: code }, signal })),
    [visitors, code],
  );
  if (isGone(link.problem)) return <NoPage title="app.visitor.book.gone" text="app.visitor.book.goneText" />;
  if (!link.data) return <Waiting title="app.visitor.book.loading" {...link} />;
  return (
    <VisitorWords zone={link.data.time_zone}>
      <Asking code={code} link={link.data} onGone={link.reload} />
    </VisitorWords>
  );
}

/** What was asked for, kept while the page is open: a mistyped address is changed, not all of it entered again. */
interface Asked {
  contact: Contact;
  times: Times;
  amount: string;
}

function Asking(props: { code: string; link: LinkShown; onGone(): void }) {
  const { code, link, onGone } = props;
  const [asked, setAsked] = useState<Asked | undefined>();
  const [sent, setSent] = useState(false);
  if (sent && asked) return <CheckEmail to={asked.contact.email} onAgain={() => setSent(false)} />;
  const Body = link.item_id === null ? CategoryBody : ItemBody;
  return (
    <Body
      code={code}
      link={link}
      before={asked}
      onGone={onGone}
      onSent={(now) => {
        setAsked(now);
        setSent(true);
      }}
    />
  );
}

interface BodyProps {
  code: string;
  link: LinkShown;
  /** What was asked for before, when it is changed. */
  before: Asked | undefined;
  /** An email went out. */
  onSent(asked: Asked): void;
  /** The server says that the link isn't in use: read again, it says so itself, or that it still is. */
  onGone(): void;
}

/** A link was sent: the same words whoever's address it is, and whether or not an email went. */
function CheckEmail(props: { to: string; onAgain(): void }) {
  const { t } = useI18n();
  return (
    <Page card title={t('app.visitor.sent.title')}>
      <p>{t('app.visitor.sent.text', { email: props.to })}</p>
      <Notice kind="info">{t('app.visitor.sent.notYet')}</Notice>
      <Small>{t('app.visitor.sent.noEmail')}</Small>
      <Button onClick={props.onAgain} sx={{ justifySelf: 'start' }}>
        {t('app.visitor.sent.again')}
      </Button>
    </Page>
  );
}

/** `value` once it has stood still for a moment. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = setTimeout(() => setSettled(value), SETTLED);
    return () => clearTimeout(timer);
  }, [value, settled]);
  return settled;
}

/** What of the link is free from `start` to `end`; undefined until it's known for just that time. */
function useFree(code: string, start: string | null, end: string | null, amount: number | null, onGone: () => void) {
  const { visitors } = useClients();
  const wanted = JSON.stringify([start, end, amount]);
  const asked = useSettled(wanted);
  const [more, setMore] = useState<{ asked: string; items: FreeItem[]; cursor: string | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const read = (cursor: string | null, signal?: AbortSignal): Promise<FreeItems> => {
    const [from, to, many] = JSON.parse(asked) as [string, string, number | null];
    return unwrap(
      visitors.POST('/v1/plugins/products/visitors/items', {
        body: { link: code, start: from, end: to, amount: many, cursor },
        ...(signal ? { signal } : {}),
      }),
    );
  };
  const found = useApi(
    async (signal) => (asked.startsWith('[null') || start === null || end === null ? null : read(null, signal)),
    [visitors, code, asked],
  );
  useGone(found.problem, onGone);
  const current = asked === wanted && !found.loading;
  const added = more?.asked === asked ? more : null;
  async function next() {
    const cursor = added ? added.cursor : (found.data?.next_cursor ?? null);
    if (cursor === null) return;
    setAdding(true);
    try {
      const page = await read(cursor);
      setMore({ asked, items: [...(added?.items ?? []), ...page.items], cursor: page.next_cursor });
    } catch (error) {
      if (isGone(problemOf(error).problem)) onGone(); // else the button stays for another try
    } finally {
      setAdding(false);
    }
  }
  return {
    answer: current ? (found.data ?? undefined) : undefined,
    problem: current ? found.problem : null,
    items: [...(found.data?.items ?? []), ...(added?.items ?? [])],
    more: added ? added.cursor !== null : Boolean(found.data?.next_cursor),
    adding,
    next: () => void next(),
    reload: found.reload,
  };
}

/** Sends what the form asks for, and goes on to where the visitor finds it. */
function useAsk(code: string, onSent: (contact: Contact) => void, onGone: () => void) {
  const { visitors } = useClients();
  const { language, tag } = useI18n();
  const navigate = useNavigate();
  return async (
    item: string,
    span: { start: string; end: string },
    amount: number | null,
    data: FormData,
  ): Promise<void> => {
    const contact = contactOf(data);
    let answer: components['schemas']['Asked'];
    try {
      answer = await unwrap(
        visitors.POST('/v1/plugins/products/visitors/ask', {
          body: { link: code, item_id: item, ...span, amount, ...contact, locale: language },
        }),
      );
    } catch (error) {
      const refused = plainly(error, tag);
      if (isGone(refused.problem)) onGone();
      throw refused;
    }
    if (answer.next === 'visit' && answer.visit) navigate(`/${answer.visit}`);
    else onSent(contact);
  };
}

/** What the rules allow, in a sentence each. */
function Limits(props: { link: LinkShown }) {
  const { t, translator, tag, language } = useI18n();
  const { link } = props;
  const lines = [
    link.longest && t('app.visitor.limits.longest', { max: lengthText(link.longest, language) }),
    link.soonest && t('app.visitor.limits.soonest', { min: lengthText(link.soonest, language) }),
    link.farthest && t('app.visitor.limits.farthest', { max: lengthText(link.farthest, language) }),
    link.last_day &&
      issueLines([{ code: 'products.link_last_day', params: { last_day: link.last_day } }], translator, tag).join(' '),
  ].filter(Boolean);
  return lines.length > 0 ? <Small>{lines.join(' ')}</Small> : null;
}

/** What the button does, and who decides. */
function Decides(props: { link: LinkShown }) {
  const { t } = useI18n();
  const { link } = props;
  if (!link.needs_approval) return null;
  return <Small>{t('app.visitor.book.approval', { organization: link.organization })}</Small>;
}

/** Whether it's free then, or why not; read out as it changes. */
function FreeLine(props: { free: ReturnType<typeof useFree>; valid: boolean }) {
  const { t, translator, tag } = useI18n();
  const { free, valid } = props;
  let said: ReactNode = null;
  let wrong = false;
  if (valid) {
    if (free.problem) said = translator.formatProblem(free.problem);
    else if (!free.answer) said = t('app.equipment.book.checking');
    else if (free.answer.issues.length > 0) {
      wrong = true;
      said = issueLines(free.answer.issues, translator, tag).map((line) => <p key={line}>{line}</p>);
    } else {
      const [found] = free.answer.items;
      said =
        found && Number(found.capacity) > 1
          ? t('app.equipment.find.someFree', { left: Number(found.left), capacity: Number(found.capacity) })
          : t('app.equipment.book.free');
    }
  }
  return (
    <Box
      role="status"
      sx={{
        minHeight: 24,
        color: wrong ? 'error.main' : 'text.secondary',
        '& p': { margin: 0 },
        '&:empty': { mt: -2 },
      }}
    >
      {said}
    </Box>
  );
}

function ItemBody(props: BodyProps) {
  const { t } = useI18n();
  const { visitors } = useClients();
  const { code, link, before, onGone } = props;
  const item = link.item_id ?? '';
  const capacity = Number(link.capacity ?? 1);
  const [times, setTimes] = useState<Times>(() => before?.times ?? firstTimes(link, Date.now()));
  const [amount, setAmount] = useState(before?.amount ?? '1');
  const many = capacity > 1 ? Math.max(1, Math.trunc(Number(amount)) || 1) : null;
  const { start, end, errors } = pickedSpan(link, times, Date.now());
  const valid = start !== null && end !== null && !errors.start && !errors.end;
  const day = times.startDay;
  const stretches = useApi(
    async (signal) =>
      link.whole_days || !day
        ? null
        : (
            await unwrap(
              visitors.POST('/v1/plugins/products/visitors/times', {
                body: { link: code, item_id: item, day, amount: many },
                signal,
              }),
            )
          ).spans,
    [visitors, code, item, day, many],
  );
  useGone(stretches.problem, onGone);
  // The page opens on a time that can be booked, today or within the week: after closing time today has none any more.
  // From then on the times are the visitor's.
  const [opening, setOpening] = useState(before === undefined && !link.whole_days);
  const opened = useRef(times);
  const change = (next: Times) => {
    setOpening(false);
    setTimes(next);
  };
  const spans = stretches.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `spans` are those of `day`, once they are there.
  useEffect(() => {
    if (!opening || !spans) return;
    const [first] = spans;
    const next = nextToLookAt(link, opened.current, day);
    if (first) setTimes((now) => (fits(link, spans, now) ? now : inStretch(link, first, now)));
    else if (next) setTimes((now) => startPicked(link, now, { day: next, time: now.startTime }));
    else setTimes(opened.current);
    if (first || !next) setOpening(false);
  }, [spans, link]);
  const looking = opening && !stretches.problem;
  const free = useFree(code, valid && !looking ? start : null, valid && !looking ? end : null, many, onGone);
  const ask = useAsk(code, (contact) => props.onSent({ contact, times, amount }), onGone);

  return (
    <Page
      card
      title={t('app.visitor.book.title', { name: link.name })}
      subtitle={t('app.visitor.book.at', { organization: link.organization })}
    >
      {link.picture && <VisitorPicture code={code} item={item} />}
      {(link.place.length > 0 || link.description) && (
        <div>
          <PlaceLine path={link.place} />
          {link.description && (
            <Typography sx={{ mt: 1, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{link.description}</Typography>
          )}
        </div>
      )}
      <Form
        submit={t(link.needs_approval ? 'app.equipment.book.request' : 'app.equipment.book.submit')}
        onSubmit={async (data) => {
          if (start === null || end === null) return;
          try {
            await ask(item, { start, end }, many, data);
          } catch (error) {
            // Somebody was quicker: what is free then is read again.
            free.reload();
            stretches.reload();
            throw error;
          }
        }}
      >
        <TimeFields link={link} times={times} errors={errors} onChange={change} />
        <InZone zone={link.time_zone} />
        {spans && !looking && <Stretches link={link} times={times} spans={spans} onChange={change} />}
        <FreeLine free={free} valid={valid} />
        {capacity > 1 && (
          <CountField
            name="amount"
            label={t('app.equipment.book.amount')}
            hint={t('app.equipment.book.amountHint', { capacity })}
            max={capacity}
            value={amount}
            onChange={setAmount}
          />
        )}
        <Limits link={link} />
        <ContactFields link={link} before={before?.contact} />
        <Decides link={link} />
        <Kept link={link} />
      </Form>
      <SignInInstead link={link} />
    </Page>
  );
}

/** Whose time it is, for a visitor in another zone. */
function InZone(props: { zone: string }) {
  const { t } = useI18n();
  return browserZone() === props.zone ? null : <Small>{t('app.visitor.time.zone', { zone: props.zone })}</Small>;
}

/** For whoever has an account: the item's own page, found among their organizations, or the app for a category. */
function SignInInstead(props: { link: LinkShown }) {
  const { t } = useI18n();
  const { session } = useSession();
  const item = props.link.item_id;
  const inApp = item === null ? 'app.visitor.book.openApp' : 'app.visitor.book.inApp';
  const text = t(session ? inApp : 'app.visitor.book.haveAccount');
  return <PageLinks links={[{ to: item === null ? '/' : `/r/${item}`, text }]} />;
}

function CategoryBody(props: BodyProps) {
  const { t } = useI18n();
  const { code, link, before, onGone } = props;
  const [times, setTimes] = useState<Times>(() => before?.times ?? firstTimes(link, Date.now()));
  const [picked, setPicked] = useState<FreeItem | null>(null);
  const { start, end, errors } = pickedSpan(link, times, Date.now());
  const valid = start !== null && end !== null && !errors.start && !errors.end;
  const free = useFree(code, valid ? start : null, valid ? end : null, null, onGone);
  const issues = free.answer?.issues ?? [];
  return (
    <Page
      card
      title={t('app.visitor.book.title', { name: link.name })}
      subtitle={t('app.visitor.book.at', { organization: link.organization })}
    >
      <TimeFields link={link} times={times} errors={errors} onChange={setTimes} />
      <InZone zone={link.time_zone} />
      <Limits link={link} />
      {(!valid || !free.answer || issues.length > 0) && <FreeLine free={free} valid={valid} />}
      {valid && free.answer && issues.length === 0 && (
        <Items code={code} items={free.items} onPick={setPicked}>
          <ShowMore more={free.more} loading={free.adding} onMore={free.next} />
        </Items>
      )}
      <SignInInstead link={link} />
      {picked && start && end && (
        <AskDialog
          code={code}
          link={link}
          item={picked}
          span={{ start, end }}
          before={before?.contact}
          onSent={(contact) => props.onSent({ contact, times, amount: '1' })}
          onGone={onGone}
          onRefused={free.reload}
          onClose={() => setPicked(null)}
        />
      )}
    </Page>
  );
}

function Items(props: { code: string; items: readonly FreeItem[]; onPick(item: FreeItem): void; children: ReactNode }) {
  const { t } = useI18n();
  if (props.items.length === 0) return <p role="status">{t('app.visitor.book.noneFree')}</p>;
  return (
    <div>
      <Box
        component="ul"
        aria-label={t('app.visitor.book.freeThen')}
        sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.5 }}
      >
        {props.items.map((item) => (
          <Box component="li" key={item.item_id} sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            {item.picture && <VisitorPicture small code={props.code} item={item.item_id} />}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{item.name}</Typography>
              <PlaceLine path={item.place} />
              {Number(item.capacity) > 1 && (
                <Small>
                  {t('app.equipment.find.someFree', { left: Number(item.left), capacity: Number(item.capacity) })}
                </Small>
              )}
            </Box>
            <Button
              aria-haspopup="dialog"
              aria-label={t('app.visitor.book.title', { name: item.name })}
              onClick={() => props.onPick(item)}
            >
              {t('app.equipment.find.book')}
            </Button>
          </Box>
        ))}
      </Box>
      {props.children}
    </div>
  );
}

/** Who asks for this one of the category's items. */
function AskDialog(props: {
  code: string;
  link: LinkShown;
  item: FreeItem;
  span: { start: string; end: string };
  before: Contact | undefined;
  onSent(contact: Contact): void;
  onGone(): void;
  onRefused(): void;
  onClose(): void;
}) {
  const { t, tag } = useI18n();
  const { link, item, span } = props;
  const [amount, setAmount] = useState('1');
  const several = Number(item.capacity) > 1;
  const ask = useAsk(props.code, props.onSent, props.onGone);
  return (
    <FormDialog
      title={t('app.visitor.book.title', { name: item.name })}
      submit={t(link.needs_approval ? 'app.equipment.book.request' : 'app.equipment.book.submit')}
      onClose={props.onClose}
      onSubmit={async (data) => {
        try {
          await ask(item.item_id, span, several ? Math.max(1, Math.trunc(Number(amount)) || 1) : null, data);
        } catch (error) {
          props.onRefused();
          throw error;
        }
      }}
    >
      <Typography sx={{ fontWeight: 600 }}>{formatWhen(span.start, span.end, tag, link.time_zone)}</Typography>
      {item.description && (
        <Typography sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{item.description}</Typography>
      )}
      {several && (
        <CountField
          name="amount"
          label={t('app.equipment.book.amount')}
          hint={t('app.equipment.find.someFree', { left: Number(item.left), capacity: Number(item.capacity) })}
          max={Number(item.left)}
          value={amount}
          onChange={setAmount}
        />
      )}
      <ContactFields link={link} before={props.before} />
      <Decides link={link} />
      <Kept link={link} />
    </FormDialog>
  );
}
