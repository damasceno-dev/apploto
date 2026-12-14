import Constants from 'expo-constants';
import { capabilityLinks } from '@/account/capability';

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  return capabilityLinks.receive(path, Constants.expoConfig?.extra?.accountLinkHost, initial);
}
