import { SafeAreaProvider } from 'react-native-safe-area-context';
import '../global.css';
import { AppSessionProvider } from '@/session/provider';
import { ThemeProvider } from '@/theme/provider';
import { ShellProvider } from '@/shell/provider';
import { NavigationStack } from '@/shell/stack';
import { ToastProvider } from '@/ui/feedback';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      {/* Presentation preference only; independent of identity/branch session state. */}
      <ThemeProvider>
        <ToastProvider>
          <AppSessionProvider>
            <ShellProvider>
              <NavigationStack />
            </ShellProvider>
          </AppSessionProvider>
        </ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
