import { useState, type FormEvent } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import type { CompanyOption, DriverOption } from '@/lib/deliveryOperations';

export function CompanySettings({
  available,
  companies,
  drivers,
  refresh,
}: {
  available: boolean;
  companies: CompanyOption[];
  drivers: DriverOption[];
  refresh: () => void;
}) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [driver, setDriver] = useState('');
  const [assigned, setAssigned] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  function chooseCompany(value: string) {
    const company = companies.find((c) => c.id === value);
    setId(value);
    setName(company?.name ?? '');
    setRate(company?.commission_percent?.toString() ?? '');
  }
  function chooseDriver(value: string) {
    setDriver(value);
    setAssigned(drivers.find((d) => d.id === value)?.company_id ?? '');
  }
  async function save(e: FormEvent, assignment: boolean) {
    e.preventDefault();
    if (busy || !available) return;
    setBusy(true);
    setNotice('');
    try {
      const client = createSupabaseBrowserClient();
      const result = assignment
        ? await client.rpc('set_driver_delivery_company', {
            p_driver_id: driver,
            p_company_id: assigned || null,
          })
        : await client.rpc('save_delivery_company', {
            p_id: id || null,
            p_name: name.trim(),
            p_commission_percent: rate ? Number(rate) : null,
          });
      if (result.error) throw result.error;
      if (!assignment) setId(result.data as string);
      setNotice(assignment ? 'Driver company updated.' : 'Delivery company saved.');
      refresh();
    } catch (error) {
      setNotice(
        safeDisplayError(error, { fallback: 'Could not save the change. Check the details and try again.' }),
      );
    } finally {
      setBusy(false);
    }
  }
  if (!available) return <details hidden />;
  return (
    <details className="delivery-details">
      <summary>Manage delivery companies</summary>
      <form onSubmit={(e) => save(e, false)}>
        <label>
          Company to edit
          <select value={id} onChange={(e) => chooseCompany(e.target.value)}>
            <option value="">New company</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Company name
          <input required value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Contract commission (%)
          <input
            type="number"
            min="0"
            max="100"
            step="0.01"
            placeholder="Unknown"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
        </label>
        <button disabled={busy || !name.trim()}>Save company</button>
      </form>
      <form onSubmit={(e) => save(e, true)}>
        <label>
          Driver to assign
          <select required value={driver} onChange={(e) => chooseDriver(e.target.value)}>
            <option value="">Choose driver</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Driver’s company
          <select value={assigned} onChange={(e) => setAssigned(e.target.value)}>
            <option value="">Unassigned</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <button disabled={busy || !driver}>Save assignment</button>
      </form>
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
