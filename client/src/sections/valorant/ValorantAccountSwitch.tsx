import { useSyncExternalStore } from 'react';
import type { ValorantData } from '@personal-dashboard/shared';
import { useWidget } from '../../useWidget';

type AccountId = 'valorant' | 'valorant-alt';

let selection: AccountId = 'valorant';
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function selectedAccount(): AccountId {
  return selection;
}

function selectAccount(id: AccountId) {
  if (selection === id) return;
  selection = id;
  for (const listener of listeners) listener();
}

export function useValorantAccounts() {
  const first = useWidget<ValorantData>('valorant');
  const second = useWidget<ValorantData>('valorant-alt');
  const selected = useSyncExternalStore(subscribe, selectedAccount);
  const accounts = [
    { id: 'valorant' as const, profile: first.envelope?.data?.profile },
    { id: 'valorant-alt' as const, profile: second.envelope?.data?.profile },
  ].flatMap(({ id, profile }) => profile ? [{ id, label: `${profile.name}#${profile.tag}` }] : []);
  const activeAccount = accounts.find(({ id }) => id === selected)?.id ?? accounts[0]?.id ?? 'valorant';
  const state = activeAccount === 'valorant-alt' ? second : first;
  return { accounts, activeAccount, selectAccount, state };
}

type AccountSwitchProps = Omit<ReturnType<typeof useValorantAccounts>, 'state'>;

export function ValorantAccountSwitch({ accounts, activeAccount, selectAccount }: Readonly<AccountSwitchProps>) {
  if (accounts.length < 2) return null;

  return (
    <div className="valorant-periods valorant-account-switch" role="group" aria-label="Valorant account">
      {accounts.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === activeAccount}
          className={id === activeAccount ? 'is-selected' : undefined}
          onClick={() => selectAccount(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
