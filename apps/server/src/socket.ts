import type { Server, Socket } from 'socket.io';
import { Ack, GameCommandName, commandToAction } from '@durak/shared';
import { AuthError, SessionUser, verifySession } from './auth.js';
import type { Config } from './config.js';
import { log } from './log.js';
import type { RoomService } from './rooms.js';

type AnyAck = (a: Ack<any>) => void;

function isCmd(p: any): boolean {
  return (
    p &&
    typeof p === 'object' &&
    typeof p.roomId === 'string' &&
    p.roomId.length <= 64 &&
    typeof p.actionId === 'string' &&
    p.actionId.length > 0 &&
    p.actionId.length <= 80 &&
    Number.isInteger(p.expectedVersion)
  );
}

export function attachSocketHandlers(io: Server, svc: RoomService, cfg: Config) {
  io.use((socket, next) => {
    try {
      const user = verifySession(socket.handshake.auth?.token, cfg.sessionSecret);
      socket.data.user = user;
      next();
    } catch (e) {
      next(new Error(e instanceof AuthError ? e.code : 'UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = socket.data.user as SessionUser;
    const cs = socket as unknown as Parameters<RoomService['attach']>[1];

    const on = (ev: string, h: (p: any) => Promise<Ack<any>> | Ack<any>) => {
      socket.on(ev, async (p: any, ack: AnyAck) => {
        if (typeof ack !== 'function') ack = () => {};
        try {
          if (!p || typeof p !== 'object') return ack({ ok: false, error: 'BAD_REQUEST' });
          ack(await h(p));
        } catch (e) {
          log('error', 'handler failed', { ev, err: String(e) });
          ack({ ok: false, error: 'INTERNAL' });
        }
      });
    };
    const cmd = (ev: string, h: (p: any) => Promise<Ack<any>> | Ack<any>) =>
      on(ev, (p) => (isCmd(p) ? h(p) : { ok: false, error: 'BAD_REQUEST' }));

    on('room:create', (p) => (typeof p.actionId === 'string' && p.actionId.length <= 80 ? svc.createRoom(user, p, cs) : { ok: false, error: 'BAD_REQUEST' }));
    on('room:join', (p) => svc.joinByInvite(user, p, cs));
    on('room:resume', (p) => svc.resume(user, String(p.roomId), cs));
    on('state:sync', (p) => svc.sync(user, String(p.roomId)));
    cmd('room:ready', (p) => svc.setReady(user, p));
    cmd('room:avatar', (p) => svc.setAvatar(user, p));
    cmd('room:settings', (p) => svc.updateSettings(user, p));
    cmd('room:addBot', (p) => svc.addBot(user, p));
    cmd('room:removeBot', (p) => svc.removeBot(user, p));
    cmd('room:start', (p) => svc.start(user, p));
    cmd('room:rematch', (p) => svc.rematch(user, p));
    cmd('room:leave', (p) => svc.leave(user, p));
    for (const ev of ['game:attack', 'game:defend', 'game:transfer', 'game:pass', 'game:take'] as GameCommandName[])
      cmd(ev, (p) => svc.gameAction(user, p, commandToAction(ev, p)));
    on('chat:send', (p) =>
      typeof p.roomId === 'string' && typeof p.actionId === 'string' && p.actionId.length <= 80 ? svc.chatSend(user, p) : { ok: false, error: 'BAD_REQUEST' },
    );
    on('chat:history', (p) => svc.chatHistory(user, String(p.roomId)));
    on('chat:react', (p) => svc.react(user, { roomId: String(p.roomId), kind: p.kind, value: String(p.value) }));

    socket.on('disconnect', () => svc.detach(cs));
  });
}
