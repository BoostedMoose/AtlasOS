// The shell: the map full-screen and the panels over it, laid out for a desktop or a phone.
import { usePhoneLayout } from './common.tsx';
import { Desktop } from './Desktop.tsx';
import { Phone } from './Phone.tsx';
import { AppFrame } from './AppFrame.tsx';
import { useFollow } from './follow.ts';
import { useDropGuard } from '../ui/attachments.tsx';
import './shell.css';
import './phone.css';

export function Shell() {
  useFollow();
  useDropGuard();
  const phone = usePhoneLayout();
  // the app beside the layouts, not in them: it stays as it is when the phone is turned
  return <>{phone ? <Phone /> : <Desktop />}<AppFrame phone={phone} /></>;
}
