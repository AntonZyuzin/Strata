import {
  atLeast,
  type BoardAccess,
  type Fellow,
  type Grant,
  type Role,
  type ServerHome,
  type SpaceAccessInfo,
} from '@strata/backend';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard';
import { Icon } from '../icons/Icon';
import { Glyph } from '../TabBar';
import { PersonPicker } from './PersonPicker';
import { calledIn, pathOf, serverErrorText } from './page';
import { Avatar, Confirm, Failure, Modal, type RoleDeed, RoleSelect } from './parts';

/** What is shared: a board with whom its owner likes, or a workspace with its members. */
export type Shared =
  | { t: 'board'; space: string; board: string; name: string }
  | { t: 'space'; space: string; name: string };

const BOARD_ROLES = ['viewer', 'commenter', 'editor'] as const;
const SPACE_ROLES = ['viewer', 'editor'] as const;

/** The two answers of the server read as one: who has what. */
interface Who {
  role: Role;
  owner: Fellow;
  people: Grant[];
  everyone: Role | null;
  link: BoardAccess['link'] | null;
  guests: boolean;
}

const ofBoard = (a: BoardAccess): Who => a;
const ofSpace = (a: SpaceAccessInfo): Who => ({
  role: a.role,
  owner: a.owner,
  people: a.members,
  everyone: a.everyone,
  link: null,
  guests: false,
});

type Ask =
  /** «Готово» with someone chosen and not invited: they would be left out in silence. */
  { t: 'invite'; person: Fellow } | { t: 'owner'; person: Fellow } | { t: 'link' };

/**
 * «Поделиться» of a board and «Участники» of a workspace (06 §16, ADR-0018),
 * as Figma's window: a person invited by name with a role, who has access and
 * what they may, everyone on the server, anyone with the link; the link's
 * button is always at hand. Every change is done at once — there is nothing
 * to save. One who does not own it sees the list and may leave.
 */
export function AccessWindow(props: {
  locale: Locale;
  home: ServerHome;
  /** One's own account: marked in the list. */
  me: string;
  what: Shared;
  /** Where links lead: the page's own address, or the server's on the desktop. */
  origin: string;
  onClose: () => void;
  /** One has left it: its window and tab go. */
  onLeft: () => void;
}) {
  const { locale, home, me, what } = props;
  const { api, line } = home;
  const board = what.t === 'board' ? what.board : null;
  const [who, setWho] = useState<Who | null>(null);
  const [people, setPeople] = useState<Fellow[]>([]);
  const [chosen, setChosen] = useState<Fellow | null>(null);
  const [role, setRole] = useState<Role>(board ? 'commenter' : 'editor');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  /** What was just done, said under the list. */
  const [said, setSaid] = useState<string | null>(null);
  /** The clipboard refused: the address to copy by hand. */
  const [address, setAddress] = useState<string | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (address) addressRef.current?.select();
  }, [address]);
  const invite = useRef<HTMLInputElement>(null);
  const done = useRef<HTMLButtonElement>(null);

  const read = useCallback(async () => {
    setWho(
      board
        ? ofBoard(await api.boardAccess(what.space, board))
        : ofSpace(await api.spaceAccess(what.space)),
    );
  }, [api, board, what.space]);

  useEffect(() => {
    read().catch(setFailed);
    api.people().then(setPeople, () => undefined);
    // Another owner's window, an administrator: what they change is shown.
    return line.subscribe((e) => {
      if (e.type === 'lists' || (e.type === 'access' && e.ws === what.space)) {
        read().catch(() => undefined);
      }
    });
  }, [read, api, line, what.space]);

  const run = async (f: () => Promise<unknown>, after?: string) => {
    if (busy) return false;
    setBusy(true);
    setFailed(null);
    setSaid(null);
    try {
      await f();
      await read();
      if (after) setSaid(after);
      return true;
    } catch (e) {
      setFailed(e);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const owns = who?.role === 'owner';
  // What the window has is known when the server answers: the focus waits on
  // the window itself, and goes where one begins — nothing typed at once is
  // `Enter` on «Готово».
  const known = who !== null;
  useEffect(() => {
    const at = document.activeElement;
    const waits = at === document.body || at?.matches('.window.dialog');
    if (known && waits) (owns ? invite : done).current?.focus();
  }, [known, owns]);
  const roles: readonly Role[] = board ? BOARD_ROLES : SPACE_ROLES;
  const hint = (r: Role) =>
    t(locale, (board ? `role.hint.${r}` : `role.hint.space.${r}`) as MessageKey);
  const listed = new Set([who?.owner.id, ...(who?.people.map((p) => p.person.id) ?? [])]);
  const others = people.filter((p) => !listed.has(p.id));

  const give = (p: Fellow, r: Role) =>
    board ? api.setBoardPerson(what.space, board, p.id, r) : api.setMember(what.space, p.id, r);
  const take = (p: Fellow) =>
    board ? api.removeBoardPerson(what.space, board, p.id) : api.removeMember(what.space, p.id);

  const send = (then?: () => void) => {
    if (!chosen) {
      invite.current?.focus();
      return;
    }
    void run(() => give(chosen, role)).then((ok) => {
      if (!ok) return;
      setChosen(null);
      if (then) then();
      else invite.current?.focus();
    });
  };

  const leave = () => {
    const mine = who?.people.find((p) => p.person.id === me)?.person;
    if (!mine) return;
    setBusy(true);
    take(mine).then(props.onLeft, (e: unknown) => {
      setFailed(e);
      setBusy(false);
    });
  };

  const copy = async () => {
    const token = who?.link?.token;
    const path =
      who?.link?.role && token
        ? pathOf({ t: 'link', token })
        : pathOf({ t: 'board', space: what.space, board: board ?? '' });
    const url = props.origin + path;
    const ok = await copyText(url);
    setAddress(ok ? null : url);
    setFailed(null);
    setSaid(
      t(
        locale,
        !ok
          ? 'share.copyFailed'
          : !owns
            ? 'share.copied'
            : who?.link?.role
              ? 'share.copiedOpen'
              : 'share.copiedClosed',
      ),
    );
  };

  const deeds = (p: Fellow): RoleDeed[] => [
    {
      key: 'owner',
      label: t(locale, board ? 'share.pass' : 'members.pass'),
      run: () => setAsk({ t: 'owner', person: p }),
    },
    {
      key: 'remove',
      label: t(locale, board ? 'share.remove' : 'members.remove'),
      run: () => {
        void run(() => take(p));
        // Their row goes with the list's focus: it stays in the window.
        invite.current?.focus();
      },
    },
  ];

  const title = t(locale, board ? 'share.title' : 'members.title', { name: what.name });
  const row = (p: Fellow, r: Role) => {
    const mine = p.id === me;
    return (
      <li key={p.id} className="srv-access-row">
        <Avatar id={p.id} name={p.name} />
        <span className="srv-person-name" title={p.name}>
          {p.name}
          {mine ? <span className="srv-you"> · {t(locale, 'server.you')}</span> : null}
        </span>
        <span className="srv-person-login" title={p.login}>
          {p.login}
        </span>
        {r !== 'owner' && owns ? (
          <RoleSelect
            locale={locale}
            label={t(locale, 'share.roleOf', { name: p.name })}
            value={r}
            roles={roles}
            hints={hint}
            deeds={deeds(p)}
            disabled={busy}
            onRole={(next) => next && void run(() => give(p, next))}
          />
        ) : (
          <span className="srv-role-fixed">{t(locale, `role.${r}` as MessageKey)}</span>
        )}
      </li>
    );
  };

  return (
    <>
      <Modal
        title={title}
        className="srv-access"
        closeLabel={t(locale, board ? 'share.close' : 'members.close')}
        onClose={props.onClose}
      >
        <div className="window-body srv-access-body">
          {owns ? (
            <div className="srv-invite">
              <PersonPicker
                locale={locale}
                label={t(locale, 'share.invite')}
                placeholder={t(locale, 'share.invitePlaceholder')}
                nobody={t(
                  locale,
                  people.length <= 1
                    ? 'share.alone'
                    : board
                      ? 'share.nobody'
                      : 'server.error.no-account',
                )}
                people={others}
                everyone={people}
                chosen={chosen}
                onChoose={setChosen}
                onSend={() => send()}
                inputRef={invite}
              />
              <RoleSelect
                locale={locale}
                label={t(locale, 'share.role')}
                value={role}
                roles={roles}
                hints={hint}
                onRole={(r) => r && setRole(r)}
              />
              <button
                type="button"
                className={chosen ? 'is-default' : undefined}
                disabled={busy}
                onClick={() => send()}
              >
                {t(locale, 'share.inviteDo')}
              </button>
            </div>
          ) : who ? (
            <p className="srv-text srv-quiet">
              {t(locale, 'share.readOnly', { name: who.owner.name })}
            </p>
          ) : null}
          <ul
            className="srv-access-list"
            aria-label={t(locale, board ? 'share.list' : 'members.list')}
            aria-busy={who === null}
          >
            {who ? row(who.owner, 'owner') : null}
            {who?.people.map((g) => row(g.person, g.role))}
          </ul>
          <div className="srv-access-all">
            <div className="srv-access-row">
              <span className="srv-access-icon">
                <Icon name="internet" />
              </span>
              <span className="srv-access-name">
                {t(locale, board ? 'share.everyone' : 'members.everyone')}
              </span>
              {owns ? (
                <RoleSelect
                  locale={locale}
                  label={t(locale, 'share.roleOf', { name: t(locale, 'share.everyone') })}
                  value={who?.everyone ?? null}
                  roles={[null, ...roles]}
                  hints={hint}
                  disabled={busy}
                  onRole={(r) =>
                    void run(() =>
                      board
                        ? api.setBoardEveryone(what.space, board, r)
                        : api.setSpaceEveryone(what.space, r),
                    )
                  }
                />
              ) : (
                <span className="srv-role-fixed">
                  {t(locale, `role.${who?.everyone ?? 'none'}` as MessageKey)}
                </span>
              )}
            </div>
            {board ? (
              <div className="srv-access-row">
                <span className="srv-access-icon">
                  <Icon name="filetype-symlink" />
                </span>
                <span
                  className="srv-access-name"
                  title={
                    who
                      ? `${t(locale, 'share.byLink')} — ${t(locale, who.guests ? 'share.guests' : 'share.noGuests')}`
                      : undefined
                  }
                >
                  {t(locale, 'share.byLink')}
                </span>
                {owns ? (
                  <RoleSelect
                    locale={locale}
                    label={t(locale, 'share.roleOf', { name: t(locale, 'share.byLink') })}
                    value={who?.link?.role ?? null}
                    roles={[null, ...roles]}
                    hints={hint}
                    deeds={
                      who?.link?.role
                        ? [
                            {
                              key: 'replace',
                              label: t(locale, 'share.replace'),
                              run: () => setAsk({ t: 'link' }),
                            },
                          ]
                        : []
                    }
                    disabled={busy}
                    onRole={(r) => void run(() => api.setBoardLink(what.space, board, r))}
                  />
                ) : (
                  <span className="srv-role-fixed">
                    {t(locale, `role.${who?.link?.role ?? 'none'}` as MessageKey)}
                  </span>
                )}
              </div>
            ) : null}
          </div>
          {address ? (
            <input
              ref={addressRef}
              className="field srv-address"
              readOnly
              aria-label={t(locale, 'share.copyFailed')}
              value={address}
            />
          ) : null}
          {failed !== null ? (
            <Failure text={serverErrorText(locale, failed)} />
          ) : (
            <p className="srv-said" role="status" title={said ?? undefined}>
              {said}
            </p>
          )}
          <div className="dialog-actions srv-access-actions">
            {board ? (
              <button type="button" className="srv-copy" onClick={() => void copy()}>
                <Glyph name="shortcut" />
                {t(locale, 'share.copy')}
              </button>
            ) : null}
            {who && !owns && who.people.some((p) => p.person.id === me) ? (
              <button type="button" disabled={busy} onClick={leave}>
                {t(locale, board ? 'share.leave' : 'server.leaveSpace')}
              </button>
            ) : null}
            <button
              ref={done}
              type="button"
              className={chosen ? undefined : 'is-default'}
              onClick={() => (chosen ? setAsk({ t: 'invite', person: chosen }) : props.onClose())}
            >
              {t(locale, 'share.done')}
            </button>
          </div>
        </div>
      </Modal>
      {ask ? (
        <Confirm
          locale={locale}
          title={
            ask.t === 'link'
              ? t(locale, 'share.replaceAsk')
              : ask.t === 'invite'
                ? t(locale, 'share.inviteAsk', { name: calledIn(people, ask.person) })
                : t(locale, board ? 'share.passAsk' : 'members.passAsk', { name: what.name })
          }
          text={
            ask.t === 'link'
              ? t(locale, 'share.replaceText')
              : ask.t === 'invite'
                ? t(locale, 'share.inviteText', { role: t(locale, `role.${role}` as MessageKey) })
                : t(locale, board ? 'share.passText' : 'members.passText', {
                    person: calledIn(people, ask.person),
                  })
          }
          action={t(
            locale,
            ask.t === 'link'
              ? 'share.replaceDo'
              : ask.t === 'invite'
                ? 'share.inviteDo'
                : 'share.passDo',
          )}
          busy={busy}
          no={
            ask.t === 'invite'
              ? { label: t(locale, 'share.inviteNo'), run: props.onClose }
              : undefined
          }
          onCancel={() => setAsk(null)}
          onConfirm={() => {
            const a = ask;
            setAsk(null);
            if (a.t === 'invite') {
              send(props.onClose);
              return;
            }
            void run(
              () =>
                a.t === 'link'
                  ? api.replaceBoardLink(what.space, board ?? '')
                  : board
                    ? api.setBoardOwner(what.space, board, a.person.id)
                    : api.setSpaceOwner(what.space, a.person.id),
              a.t === 'link' ? t(locale, 'share.replaced') : undefined,
            );
          }}
        />
      ) : null}
    </>
  );
}

/** One may open «Поделиться» here: everybody with an account; a guest has none to share with. */
export function mayShare(home: ServerHome, role: Role | null): boolean {
  return home.me !== null && atLeast(role, 'viewer');
}
