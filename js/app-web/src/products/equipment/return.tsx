/**
 * A loan's return at the desk (M10 spec §6.3): "It’s free again from now" (`release`, ticked) when it comes back early,
 * a note about a problem, and "Take it out of service" (§6.2) for the units this loan had, not the item's others. The
 * problem note stays on the loan (the return's comment); the outage has its own note, empty at first, which everyone
 * who can see the item reads (the item's page), and says so; one press takes the problem's words over. The return goes first, then the outage; when that second
 * step fails the form says the item is still in service and offers that step again, never the return. The desk's lists
 * and an item's page (`only`: that item's units, not the loan's other items') return with it. A return is the whole
 * loan's: on an item's page, a loan of more items than that one says so and names them all.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { ApiClient, Booking, Problem } from '@open-scheduler/core';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { ChoiceLine } from '../../admin/choices';
import type { ProductsClient } from '../../api/clients';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { stale } from '../../reads/decide';
import { handOver } from '../../reads/handover-actions';
import { readAll } from '../../reads/pages';
import { Actions } from '../../ui/actions';
import { Field, TextAreaField } from '../../ui/field';
import { Notice } from '../../ui/notice';

export interface DeskItem {
  name: string;
  capacity: number;
  /** Its category's id (its resource type), for its icon; an item's page has no need of it. */
  category?: string;
}

/** What a loan takes out of service: each of its items with the units it had; null (all) when it isn't known. */
export interface Units {
  resource: string;
  amount: number | null;
}

/** The most ids one read of the items asks for: the library's limit. */
const IDS_A_READ = 100;

/**
 * The items of `ids` by id, at most `IDS_A_READ` ids a read; the library leaves unknown ones out. Today at the desk and
 * an item's page name their loans' items with it.
 */
export async function readDeskItems(
  library: ApiClient,
  ids: Iterable<string>,
  signal: AbortSignal,
): Promise<Map<string, DeskItem>> {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let at = 0; at < unique.length; at += IDS_A_READ) chunks.push(unique.slice(at, at + IDS_A_READ));
  const found = await Promise.all(
    chunks.map((chunk) =>
      readAll((cursor) =>
        unwrap(
          library.GET('/v1/resources', {
            params: { query: { id: chunk, limit: IDS_A_READ, ...(cursor ? { cursor } : {}) } },
            signal,
          }),
        ),
      ),
    ),
  );
  return new Map(
    found
      .flat()
      .map((item) => [item.id, { name: item.name, capacity: Number(item.capacity), category: item.resource_type_id }]),
  );
}

export function unitsOf(booking: Booking, items: ReadonlyMap<string, DeskItem>): Units[] {
  return booking.resources.map((allocation) => ({
    resource: allocation.resource_id,
    amount: allocation.amount ?? items.get(allocation.resource_id)?.capacity ?? null,
  }));
}

export function ReturnLoan(props: {
  library: ApiClient;
  products: ProductsClient;
  booking: Booking;
  items: ReadonlyMap<string, DeskItem>;
  /** Takes only this item's units out of service (an item's page); the loan's every item without it (the desk). */
  only?: string;
  /** The return went through and the outage is still to take: the page keeps the row until `onDone`. */
  onReturned(): void;
  /** Nothing is left to do: the row may go. `outOfService`: its items were taken out of service with the return. */
  onDone(outOfService: boolean): void;
  onStale(): void;
}) {
  const { t, tag, translator } = useI18n();
  const { booking, items } = props;
  const units = unitsOf(booking, items).filter((each) => props.only === undefined || each.resource === props.only);
  const single = units.length === 1 ? units[0] : undefined;
  // Released early only before its end (M8 spec §5.1): never for a loan the read calls overdue.
  const early = !booking.overdue && Date.parse(booking.end) > Date.now();
  const [open, setOpen] = useState(false);
  const { form, button } = useSwapped(open);
  const [release, setRelease] = useState(true);
  const [note, setNote] = useState('');
  const [outOfService, setOutOfService] = useState(false);
  const [outageNote, setOutageNote] = useState('');
  const outageField = useRef<HTMLTextAreaElement>(null);
  const [amount, setAmount] = useState(String(single?.amount ?? 1));
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  /** After the return: the units still to take out, and why the last try failed. */
  const [left, setLeft] = useState<{ units: Units[]; problem: Problem } | null>(null);
  const name = (id: string) => items.get(id)?.name ?? t('app.names.unknown');
  // On an item's page the return still takes back the loan's other items: it says so, with them all.
  const whole =
    props.only !== undefined && booking.resources.some((allocation) => allocation.resource_id !== props.only)
      ? new Intl.ListFormat(tag, { type: 'conjunction' }).format(
          booking.resources.map((allocation) => name(allocation.resource_id)),
        )
      : null;

  const takeOut = async (wanted: Units[]) => {
    const text = outageNote.trim();
    for (const [index, each] of wanted.entries()) {
      try {
        await unwrap(
          props.products.POST('/v1/plugins/products/equipment/items/{resource_id}/out-of-service', {
            params: { path: { resource_id: each.resource } },
            body: { ...(each.amount === null ? {} : { amount: each.amount }), ...(text ? { note: text } : {}) },
          }),
        );
      } catch (error) {
        const found = problemOf(error);
        if (found.handled) return false;
        setLeft({ units: wanted.slice(index), problem: found.problem });
        return false;
      }
    }
    setLeft(null);
    return true;
  };

  const wanted = (): Units[] => {
    if (!single || single.amount === null) return units;
    const chosen = Number(amount);
    const valid = Number.isInteger(chosen) && chosen >= 1 && chosen <= single.amount;
    return [{ resource: single.resource, amount: valid ? chosen : single.amount }];
  };

  const submit = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await handOver(props.library, booking, 'return', { comment: note, release: early && release });
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) {
        if (stale(found.problem)) props.onStale();
        else setRefusal(found.problem);
      }
      setBusy(false);
      return;
    }
    if (outOfService) {
      props.onReturned();
      const done = await takeOut(wanted());
      setBusy(false);
      if (done) props.onDone(true);
      return;
    }
    setBusy(false);
    props.onDone(false);
  };

  const retry = async () => {
    if (!left) return;
    setBusy(true);
    const done = await takeOut(left.units);
    setBusy(false);
    if (done) props.onDone(true);
  };

  if (!open) {
    return (
      <Button ref={button} variant="contained" color="primary" aria-expanded={false} onClick={() => setOpen(true)}>
        {t('app.handover.return')}
      </Button>
    );
  }
  if (left) {
    const item = [...new Set(left.units.map((each) => name(each.resource)))].join(', ');
    return (
      <Box sx={{ display: 'grid', flexBasis: '100%', gap: 1.5, maxWidth: '40rem' }}>
        <Notice kind="error">
          {t('app.equipment.return.stillInService', { item, reason: translator.formatProblem(left.problem) })}
        </Notice>
        <Actions>
          <Button variant="contained" color="primary" disabled={busy} onClick={() => void retry()}>
            {t('app.equipment.return.outOfService')}
          </Button>
          <Button variant="text" disabled={busy} onClick={() => props.onDone(false)}>
            {t('app.equipment.return.leave')}
          </Button>
        </Actions>
      </Box>
    );
  }
  return (
    <Box
      component="form"
      ref={form}
      tabIndex={-1}
      aria-label={t('app.handover.return')}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      sx={{ display: 'grid', flexBasis: '100%', gap: 1.5, maxWidth: '32rem', '&:focus': { outline: 'none' } }}
    >
      {whole !== null && <div>{t('app.equipment.return.wholeLoan', { items: whole })}</div>}
      {early && (
        <ChoiceLine kind="checkbox" label={t('app.equipment.return.release')} checked={release} onChange={setRelease} />
      )}
      <TextAreaField
        name="problem"
        label={t('app.equipment.return.problem')}
        rows={2}
        maxLength={2000}
        value={note}
        onChange={(event) => setNote(event.currentTarget.value)}
      />
      <ChoiceLine
        kind="checkbox"
        label={t('app.equipment.return.outOfService')}
        checked={outOfService}
        onChange={setOutOfService}
      />
      {outOfService && (
        <TextAreaField
          name="outageNote"
          ref={outageField}
          label={t('app.equipment.return.outageNote')}
          hint={t('app.equipment.item.noteHint')}
          rows={2}
          maxLength={2000}
          value={outageNote}
          onChange={(event) => setOutageNote(event.currentTarget.value)}
        />
      )}
      {outOfService && note.trim() !== '' && outageNote.trim() === '' && (
        <div>
          <Button
            variant="text"
            color="primary"
            size="small"
            sx={{ ml: -1.25 }}
            onClick={() => {
              setOutageNote(note);
              outageField.current?.focus(); // the button goes
            }}
          >
            {t('app.equipment.return.sameNote')}
          </Button>
        </div>
      )}
      {outOfService && single && single.amount !== null && single.amount > 1 && (
        <Field
          name="amount"
          type="number"
          label={t('app.equipment.return.amount', { count: single.amount })}
          inputMode="numeric"
          min={1}
          max={single.amount}
          step={1}
          value={amount}
          onChange={(event) => setAmount(event.currentTarget.value)}
        />
      )}
      <Actions>
        <Button type="submit" variant="contained" color="primary" disabled={busy}>
          {t('app.equipment.return.confirm')}
        </Button>
        <Button disabled={busy} onClick={() => setOpen(false)}>
          {t('app.cancel')}
        </Button>
      </Actions>
      {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
    </Box>
  );
}

/** The button and the form take each other's place: the focus goes to the one that came, so the keyboard goes on. */
function useSwapped(open: boolean): {
  form: RefObject<HTMLFormElement | null>;
  button: RefObject<HTMLButtonElement | null>;
} {
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const before = useRef(open);
  useEffect(() => {
    if (before.current === open) return;
    before.current = open;
    (open ? form.current : button.current)?.focus();
  }, [open]);
  return { form, button };
}
