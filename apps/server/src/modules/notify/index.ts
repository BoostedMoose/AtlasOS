import { defineModule } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import * as webpush from 'web-push';
import { Batcher } from './batch.ts';
import { loadVapid, MIGRATIONS, Pusher, validSubscription } from './push.ts';

const WORTH_A_PUSH = new Set(['permission', 'question', 'review', 'decision', 'reminder']);
const SUBJECT = 'mailto:atlasos@example.com';

export default defineModule({
  id: 'notify',
  name: 'Notifications',
  description: 'Push notifications to phones and tablets (Web Push). Needs HTTPS; on iPhone and iPad the app must be added to the home screen.',
  setup(ctx) {
    ctx.db.migrate('notify', MIGRATIONS);
    const vapid = loadVapid(ctx.dataDir());
    const vapidDetails = { subject: SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey };
    const pusher = new Pusher(ctx.db, (sub, payload) => webpush.sendNotification(sub, payload, { vapidDetails, TTL: 3600, urgency: 'high' }),
      (m) => ctx.log.warn(m));

    const batcher = new Batcher((n) => { void pusher.send(n); });
    ctx.onStop(() => batcher.stop());

    ctx.provide('notifier', {
      async notify(n) {
        batcher.markSent(n.thing);
        await pusher.send(n);
      },
    });

    ctx.store.on('attention.added', (e) => {
      const kind = String(e.data?.kind ?? '');
      if (!WORTH_A_PUSH.has(kind)) return;
      const item = ctx.store.attention.get(String(e.data?.id ?? ''));
      batcher.add({ id: String(e.data?.id ?? ''), kind, title: item?.title ?? e.text ?? 'Needs you', detail: item?.detail, thing: item?.thing ?? e.thing });
    });

    // a device that was revoked or signed out must stop receiving notification titles
    ctx.store.on('access.device.revoked', (e) => {
      const n = pusher.removeDevice(String(e.data?.device ?? ''));
      if (n) ctx.log.info(`removed ${n} push subscription(s) of a signed-out device`);
    });

    ctx.action({
      name: 'push.key',
      description: 'Public key a device needs to subscribe to push notifications.',
      handler: () => ({ publicKey: vapid.publicKey }),
    });
    ctx.action({
      name: 'push.subscribe',
      description: 'Register this device for push notifications.',
      audience: 'owner',
      params: { type: 'object', properties: { subscription: { type: 'object', description: 'PushSubscription.toJSON()' }, label: { type: 'string', description: 'device name' } }, required: ['subscription'] },
      handler: (p, caller) => {
        if (!validSubscription(p.subscription)) throw new ActionError('This is not a valid push subscription (it needs an https endpoint and keys).');
        pusher.subscribe(p.subscription, typeof p.label === 'string' ? p.label : undefined, caller.device);
        return { devices: pusher.list().length };
      },
    });
    ctx.action({
      name: 'push.unsubscribe',
      description: 'Stop push notifications to a device.',
      audience: 'owner',
      params: { type: 'object', properties: { endpoint: { type: 'string' } }, required: ['endpoint'] },
      handler: (p) => ({ removed: pusher.unsubscribe(String(p.endpoint)), devices: pusher.list().length }),
    });
    ctx.action({
      name: 'push.test',
      description: 'Send a test notification to all subscribed devices.',
      audience: 'owner',
      handler: async () => {
        const devices = pusher.list().length;
        if (!devices) throw new ActionError('No device is subscribed yet. Open AtlasOS over HTTPS (on iPhone: from the home screen) and allow notifications.');
        return await pusher.send({ title: 'AtlasOS', body: 'Notifications work on this device.' });
      },
    });
  },
});
