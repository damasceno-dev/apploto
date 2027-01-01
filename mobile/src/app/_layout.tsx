import { useEffect, useState } from 'react';
import {
  restoreDeletion,
  InvalidDeletionReceipt,
  discardInvalidReceipt,
} from '@/account/deletion-recovery';
import { IdentitySheet } from '@/shell/entry';
import { Button, Notice } from '@/ui';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import '../global.css';
import { AppSessionProvider } from '@/session/provider';
import { ThemeProvider } from '@/theme/provider';
import { ShellProvider } from '@/shell/provider';
import { NavigationStack } from '@/shell/stack';
import { ToastProvider } from '@/ui/feedback';
import { installCrashReporting } from '@/config/crash-reporting';

// Off without `EXPO_PUBLIC_SENTRY_DSN`: nothing is installed and nothing is sent.
installCrashReporting(process.env.EXPO_PUBLIC_SENTRY_DSN, Platform.OS);

export default function RootLayout() {
  const [state, setState] = useState<'reading' | 'ready' | 'error' | 'invalid' | 'discarding'>(
    'reading',
  );
  useEffect(() => {
    if (state === 'reading')
      void restoreDeletion().then(
        () => setState('ready'),
        (e) => setState(e instanceof InvalidDeletionReceipt ? 'invalid' : 'error'),
      );
  }, [state]);
  return (
    <SafeAreaProvider>
      {/* Presentation preference only; independent of identity/branch session state. */}
      <ThemeProvider>
        <ToastProvider>
          {state === 'invalid' || state === 'discarding' ? (
            <IdentitySheet title="Comprovante inválido">
              <Notice
                kind="warning"
                title="Não foi possível ler o comprovante de exclusão."
                body="Descartar este comprovante não confirma nem repete a exclusão. Consulte seu e-mail para conferir o resultado."
                actions={
                  <Button
                    label="Descartar comprovante inválido"
                    loading={state === 'discarding'}
                    onPress={() => {
                      setState('discarding');
                      void discardInvalidReceipt().then(
                        () => setState('ready'),
                        () => setState('error'),
                      );
                    }}
                  />
                }
              />
            </IdentitySheet>
          ) : state === 'error' ? (
            <Notice
              kind="warning"
              title="Não foi possível conferir os dados deste dispositivo."
              actions={<Button label="Tentar novamente" onPress={() => setState('reading')} />}
            />
          ) : state === 'ready' ? (
            <AppSessionProvider>
              <ShellProvider>
                <NavigationStack />
              </ShellProvider>
            </AppSessionProvider>
          ) : null}
        </ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
