import { useState } from 'react';
import { Linking } from 'react-native';
import { Button, Notice } from '@/ui';

const pages = {
  privacidade: 'Privacidade',
  suporte: 'Suporte',
  'excluir-conta': 'Como excluir sua conta',
};
export function publicAddress(
  page: keyof typeof pages,
  host = process.env.EXPO_PUBLIC_ACCOUNT_LINK_HOST,
) {
  return host && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
    ? 'https://' + host + '/' + page
    : null;
}
export function PublicLinks({ support = false }: { support?: boolean }) {
  const [opened, setOpened] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      {(Object.keys(pages) as (keyof typeof pages)[])
        .filter((page) => !support || page === 'suporte')
        .map((page) => (
          <Button
            key={page}
            testID={'public-' + page}
            label={support ? 'Abrir Suporte' : pages[page]}
            variant="link"
            role="link"
            onPress={() => {
              setOpened('');
              const address = publicAddress(page);
              if (!address) {
                setError('O endereço das páginas públicas não está configurado neste aplicativo.');
                return;
              }
              setError('');
              void Linking.openURL(address)
                .then(() => setOpened(address))
                .catch(() => setError('Não foi possível abrir a página. Tente novamente.'));
            }}
          />
        ))}
      {opened ? <Notice kind="info" title="Link enviado ao navegador" body={opened} /> : null}
      {error ? <Notice kind="warning" title={error} /> : null}
    </>
  );
}
