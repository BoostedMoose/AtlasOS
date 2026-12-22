import { defineModule } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import * as webpush from 'web-push';
import { Announcer } from './announce.ts';
import { reached } from './limits.ts';
import { loadVapid, MIGRATIONS, Pusher, validSubscription } from './push.ts';

const LIMITS_EVERY_MS = 60_000;
let announcer: Announcer | undefined;
const SUBJECT = 'mailto:atlasos@example.com';

export default defineModule({
  id: 'notify',
  name: 'Notifications',
  description: 'Push notifications to phones and tablets (Web Push). Needs HTTPS; on iPhone and iPad the app must be added to the home screen.',
  setup(ctx) {
    ctx.db.migrate('notify', MIGRATIONS);
    const vapid = loadVapid(ctx.dataDir());
    const vapidDetails = { subject: SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey };
    const pusher = new Pusher(ctx.db, (sub, payload, TTL) => webpush.sendNotification(sub, payload, { vapidDetails, TTL, urgency: 'high' }),
      (m) => ctx.log.warn(m));

    const a = new Announcer({
      db: ctx.db, send: (n) => { void pusher.send(n); }, item: (id) => ctx.store.attention.get(id), config: () => ctx.config.value.notifications,
    });
    announcer = a;
    ctx.config.onChange((_c, changed) => { if (changed.includes('notifications')) a.schedule(); });
    const limits = setInterval(() => {
      for (const r of reached(ctx.db, ctx.store.limits, Date.now())) {
        ctx.store.emit('limit.high', { text: r.text, data: { provider: r.gauge.provider, window: r.gauge.window, usedPct: r.gauge.usedPct ?? null } });
      }
    }, LIMITS_EVERY_MS);
    ctx.onStop(() => { clearInterval(limits); a.stop(); });

    let lastItem = 0;
    ctx.store.on('attention.added', (e) => {
      const item = ctx.store.attention.get(String(e.data?.id ?? ''));
      if (!item) return;
      lastItem = Date.now();
      a.added(item);
    });

    ctx.provide('notifier', {
      async notify(n) {
        // items are pushed by themselves: a message sent along with one would tell the same thing twice
        if (Date.now() - lastItem < 2000) return;
        a.note({ title: n.title, body: n.body, url: n.thing ? `/?focus=${encodeURIComponent(n.thing)}` : '/', tag: n.thing });
      },
      finished: (run) => a.finished(run),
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
  ready() {
    announcer?.schedule();
  },
});
