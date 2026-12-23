/**
 * A loan's return at the desk (M10 spec §6.3): "It’s free again from now" (`release`, ticked) when it comes back early,
 * a note about a problem, and "Take it out of service" (§6.2) for the units this loan had, not the item's others. The
 * problem note stays on the loan (the return's comment); the outage has its own note, empty at first, which everyone
 * who can see the item reads (the item's page), and says so. The return goes first, then the outage; when that second
 * step fails the form says the item is still in service and offers that step again, never the return. The desk's lists
 * and an item's page (`only`: that item's units, not the loan's other items') return with it. A return is the whole
 * loan's: on an item's page, a loan of more items than that one says so and names them all.
 */
import type { ApiClient, Booking, Problem } from '@open-scheduler/core';
import { useId, useState } from 'react';
import type { ProductsClient } from '../../api/clients';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { stale } from '../../reads/decide';
import { handOver } from '../../reads/handover-actions';
import { readAll } from '../../reads/pages';

export interface DeskItem {
  name: string;
  capacity: number;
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
  return new Map(found.flat().map((item) => [item.id, { name: item.name, capacity: Number(item.capacity) }]));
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
  /** Nothing is left to do: the row may go. */
  onDone(): void;
  onStale(): void;
}) {
  const { t, tag, translator } = useI18n();
  const { booking, items } = props;
  const units = unitsOf(booking, items).filter((each) => props.only === undefined || each.resource === props.only);
  const single = units.length === 1 ? units[0] : undefined;
  // Released early only before its end (M8 spec §5.1): never for a loan the read calls overdue.
  const early = !booking.overdue && Date.parse(booking.end) > Date.now();
  const [open, setOpen] = useState(false);
  const [release, setRelease] = useState(true);
  const [note, setNote] = useState('');
  const [outOfService, setOutOfService] = useState(false);
  const [outageNote, setOutageNote] = useState('');
  const noteId = useId();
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
      if (done) props.onDone();
      return;
    }
    setBusy(false);
    props.onDone();
  };

  const retry = async () => {
    if (!left) return;
    setBusy(true);
    const done = await takeOut(left.units);
    setBusy(false);
    if (done) props.onDone();
  };

  if (!open) {
    return (
      <div className="actions">
        <button type="button" className="button primary" aria-expanded={false} onClick={() => setOpen(true)}>
          {t('app.handover.return')}
        </button>
      </div>
    );
  }
  if (left) {
    const item = [...new Set(left.units.map((each) => name(each.resource)))].join(', ');
    return (
      <div className="decision-actions">
        <p className="notice problem" role="alert">
          {t('app.equipment.return.stillInService', { item, reason: translator.formatProblem(left.problem) })}
        </p>
        <div className="actions">
          <button type="button" className="button primary" disabled={busy} onClick={() => void retry()}>
            {t('app.equipment.return.outOfService')}
          </button>
          <button type="button" className="button" disabled={busy} onClick={props.onDone}>
            {t('app.equipment.return.leave')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="decision-actions"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {whole !== null && <p>{t('app.equipment.return.wholeLoan', { items: whole })}</p>}
      {early && (
        <div className="field checkbox-field">
          <label>
            <input type="checkbox" checked={release} onChange={(event) => setRelease(event.currentTarget.checked)} />{' '}
            {t('app.equipment.return.release')}
          </label>
        </div>
      )}
      <label className="field">
        <span>{t('app.equipment.return.problem')}</span>
        <textarea value={note} maxLength={2000} onChange={(event) => setNote(event.currentTarget.value)} />
      </label>
      <div className="field checkbox-field">
        <label>
          <input
            type="checkbox"
            checked={outOfService}
            onChange={(event) => setOutOfService(event.currentTarget.checked)}
          />{' '}
          {t('app.equipment.return.outOfService')}
        </label>
      </div>
      {outOfService && (
        <div className="field">
          <label htmlFor={`${noteId}-outage`}>{t('app.equipment.return.outageNote')}</label>
          <textarea
            id={`${noteId}-outage`}
            value={outageNote}
            rows={2}
            maxLength={2000}
            aria-describedby={`${noteId}-hint`}
            onChange={(event) => setOutageNote(event.currentTarget.value)}
          />
          <p id={`${noteId}-hint`} className="field-hint">
            {t('app.equipment.item.noteHint')}
          </p>
        </div>
      )}
      {outOfService && single && single.amount !== null && single.amount > 1 && (
        <label className="field">
          <span>{t('app.equipment.return.amount', { count: single.amount })}</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={single.amount}
            step={1}
            value={amount}
            onChange={(event) => setAmount(event.currentTarget.value)}
          />
        </label>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {t('app.equipment.return.confirm')}
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
          {t('app.cancel')}
        </button>
      </div>
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
    </form>
  );
}
