// The shell: the map full-screen and the panels over it, laid out for a desktop or a phone.
import { usePhoneLayout } from './common.tsx';
import { Desktop } from './Desktop.tsx';
import { Phone } from './Phone.tsx';
import { useFollow } from './follow.ts';
import { useDropGuard } from '../ui/attachments.tsx';
import './shell.css';
import './phone.css';

export function Shell() {
  useFollow();
  useDropGuard();
  return usePhoneLayout() ? <Phone /> : <Desktop />;
}
