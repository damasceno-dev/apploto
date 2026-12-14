import { useSyncExternalStore } from 'react';
import { useRouter } from 'expo-router';
import { Button, Notice } from '@/ui';
import { capabilityLinks } from './capability';
import { Invitation } from './invitation';
import { ResetPassword } from './password';

export function CapabilityEntry({ path }: { path: '/invitation' | '/reset-password' }) {
  const router = useRouter();
  const { active, waiting } = useSyncExternalStore(
    capabilityLinks.subscribe,
    capabilityLinks.get,
    capabilityLinks.get,
  );
  const valid =
    active?.kind === 'capability' && active.value.path === path ? active.value : undefined;
  const unusable = active && active.kind !== 'capability' && active.path === path ? active : null;
  const id = valid?.id ?? unusable?.id;
  const props = {
    token: valid?.token,
    invalid: unusable?.kind === 'invalid',
  };
  function current() {
    const currentLink = capabilityLinks.get().active;
    return currentLink?.kind === 'capability' && currentLink.value.id === id;
  }
  function close() {
    if (id !== undefined) capabilityLinks.clear(id);
  }
  const competingLink = waiting ? (
    <Notice
      kind="info"
      title="Outro link foi recebido"
      body="Escolha qual link deseja usar. Abrir o novo link encerra o formulário atual."
      actions={
        <>
          <Button
            label="Abrir novo link"
            onPress={() => {
              const next = capabilityLinks.openWaiting();
              if (next && next !== path) router.replace(next);
            }}
          />
          <Button label="Continuar com este link" variant="link" onPress={capabilityLinks.ignore} />
        </>
      }
    />
  ) : null;
  return (
    <>
      {path === '/invitation' ? (
        <Invitation
          key={id}
          {...props}
          competingLink={competingLink}
          close={close}
          current={current}
        />
      ) : (
        <ResetPassword
          key={id}
          {...props}
          competingLink={competingLink}
          done={close}
          current={current}
        />
      )}
    </>
  );
}
