import { PausedReason, pausedReason } from '@/ui/paused';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { BackHandler, Keyboard, Platform, View } from 'react-native';
import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  usePathname,
  useRouter,
} from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useGetBranchMyBranches } from '@loto/api/queries';
import { formatWallDateTime, roleLabels } from '@loto/core';
import { branchForm } from './branches';
import { navigationAddress } from './navigation';
import { loginForm } from './login';
import { sessionGate, platformGate } from '@/session/gate';
import { useOptionalSession, useSession, useScopedApiClient } from '@/session/provider';
import { useTheme } from '@/theme/provider';
import { spacing, layer } from '@/theme/style';
import {
  AppText,
  Button,
  EmptyState,
  Glyph,
  Notice,
  Overlay,
  PageHeader,
  Skeleton,
  SurfacePauseProvider,
} from '@/ui';
import { ScreenScroll } from '@/ui/screen';
import { FocusRing, PressableBox, useFocusState } from '@/ui/focus';
import { PageScopeProvider } from '@/ui/page-scope';
import { TopBarAction } from '@/ui/top-bar-action';
import { BranchPicker, IdentitySheet, PasswordLogin } from './entry';
import { SessionMenu } from './menu';
import { validateResource } from '@/day/resources';
import { DaySurface, isDaySurface } from '@/day/surface';
import { TimeSurface, isTimeSurface } from '@/time/surface';
import { AdminSurface, isAdminSurface } from '@/admin/surface';
import { LedgerSurface, isLedgerSurface } from '@/ledger/surface';
import { ManagerSurface, isManagerSurface } from '@/manager/surface';
import { ReportSurface, isReportSurface } from '@/reports/surface';
import {
  destinations,
  canEnter,
  defaultMode,
  homeKey,
  matchDestination,
  menuDestinations,
  fallbackPath,
} from './policy';
import { useShell, nativeHref } from './provider';
import { DeleteAccount } from '@/account/delete-account';
import { DeletionRecovery, useHeldDeletion } from '@/account/deletion-recovery';
import { CapabilityEntry } from '@/account/entry';
import { capabilityLinks } from '@/account/capability';
import { ChangePassword, ForgotPassword, Profile } from '@/account/password';
import { OwnOperatorLinkRequest } from '@/team/link-requests';

/* eslint-disable @typescript-eslint/no-require-imports */
const DevelopmentTools = __DEV__ ? require('../probes/entry-tools').DevelopmentTools : () => null;
/* eslint-enable @typescript-eslint/no-require-imports */
/**
 * The landings: the start (`/`) and Entrar (`/entrar`). With a branch chosen, both open the link taken,
 * the remembered place or the home, and both show the same states while they do ("Abrindo…", and the
 * retry when the router could not open it).
 */
const LANDINGS: readonly string[] = ['/', '/entrar'];

export function MobileScreen() {
  const optional = useOptionalSession();
  return optional ? <FocusedRoute /> : <DevelopmentTools />;
}
/** This route's navigation (none where a test's router stands in for Expo Router's). */
const navigationOf: () => {
  addListener: (
    type: 'transitionStart' | 'beforeRemove',
    listener: (event: { data?: { closing?: boolean } }) => void,
  ) => () => void;
  isFocused: () => boolean;
} | null = typeof useNavigation === 'function' ? (useNavigation as never) : () => null;
function FocusedRoute() {
  // usePathname is global, while local params belong to a particular native stack entry.
  // An outgoing/background entry must never interpret the new route with its old params.
  const deletion = useHeldDeletion();
  const focused = useIsFocused();
  const navigation = navigationOf();
  const { leaving } = useShell();
  const path = usePathname();
  // The native stack says the screen shown is going (the iOS edge swipe, its back button) when its
  // closing transition starts, before the pop is dispatched: the visit shown ends there. A screen
  // covered by another one (no longer the focused route) ends nothing.
  useEffect(() => {
    if (!navigation) return;
    const offClosing = navigation.addListener('transitionStart', (event) => {
      if (event.data?.closing && navigation.isFocused()) {
        if (path === '/invitation') capabilityLinks.clearPath(path);
        leaving(null);
      }
    });
    // Android's back button pops the route before its closing transition starts (the screen is no
    // longer focused by then): leaving the invitation by any navigation that removes its route ends
    // its link too, and with it what was kept to complete it. A sign-in only renders the same route
    // again, so it removes nothing.
    const offRemove =
      path === '/invitation'
        ? navigation.addListener('beforeRemove', () => capabilityLinks.clearPath(path))
        : undefined;
    return () => {
      offClosing();
      offRemove?.();
    };
  }, [navigation, leaving, path]);
  if (!focused) return null;
  if (deletion && !deletion.checked)
    return (
      <IdentitySheet title="Resultado não confirmado">
        <DeletionRecovery record={deletion} />
      </IdentitySheet>
    );
  return <GuardedScreen />;
}
function GuardedScreen() {
  const deletion = useHeldDeletion();
  const { engine, snapshot, navigation } = useSession();
  const shell = useShell();
  const choiceForm = branchForm(engine);
  const choice = useSyncExternalStore(choiceForm.subscribe, choiceForm.get, choiceForm.get);
  const path = usePathname();
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  const address = navigationAddress(path, params);
  const router = useRouter();
  const [verifiedEntry, setVerifiedEntry] = useState<string | null>(null);
  const [intentFailure, setIntentFailure] = useState(false);
  /** The landing could not dispatch where it goes: it says so, and the person may try again. */
  const [unopened, setUnopened] = useState(false);
  /** Bumped to check where the landing goes again (the person tried again). */
  const [landAgain, setLandAgain] = useState(0);
  const held = useRef<string | null>(null);
  /**
   * Where this screen goes is decided once per session scope: `opening` holds that scope while a link
   * it took is being opened, `opened` once a route was dispatched (that link, or the remembered place
   * or the home). Another check of that scope (the screen rendered again) dispatches nothing over it.
   */
  const opening = useRef<number | null>(null);
  const opened = useRef<number | null>(null);
  /** The place this screen shows, as soon as it shows it; null once the screen is gone. */
  const showing = useRef<string | null>(null);
  useLayoutEffect(() => {
    showing.current = path;
    return () => {
      showing.current = null;
    };
  }, [path]);
  const entry = matchDestination(path);
  const capability = ['/reset-password', '/invitation'].includes(path);
  const profileRoute = path === '/conta' || path === '/conta/senha' || path === '/conta/excluir';
  const identityAvailability = profileRoute || path === '/plataforma';
  const picker = path === '/filiais';
  const identityRoute = identityAvailability || picker;
  const gate = sessionGate(snapshot, identityRoute ? 'identity' : 'branch');
  const needsSelfContext =
    entry?.owner === 'shift' || (entry?.owner === 'shared' && shell.mode === 'shift');
  // Presentation filters/focus do not change the authority or identity of a resource editor.
  const verificationKey = JSON.stringify([
    snapshot.scope,
    path,
    params.branchId ?? null,
    needsSelfContext,
  ]);
  // Verified M9/M10 views stay mounted (opaque, paused) through same-authority renewal so unsaved
  // editors, pickers and confirmations survive; any scope change still discards them.
  const keepTimeView = Boolean(
    entry &&
    (isTimeSurface(entry.key) ||
      isAdminSurface(entry.key) ||
      isDaySurface(entry.key) ||
      isManagerSurface(entry.key) ||
      isReportSurface(entry.key) ||
      isLedgerSurface(entry.key)) &&
    canEnter(entry, snapshot.branch?.role ?? 'Member') &&
    verifiedEntry === verificationKey &&
    snapshot.user &&
    snapshot.branch &&
    snapshot.clock &&
    !['starting', 'anonymous', 'identity', 'closing'].includes(snapshot.status),
  );
  const keepProfileView =
    profileRoute &&
    !!snapshot.user &&
    verifiedEntry === verificationKey &&
    !['starting', 'anonymous', 'closing'].includes(snapshot.status);
  const pauseTimeView =
    keepTimeView &&
    (gate !== 'allow' || snapshot.selfStatus === 'checking' || snapshot.selfStatus === 'idle');
  useEffect(() => {
    if (
      !entry ||
      (gate === 'allow' && (!params.branchId || params.branchId === snapshot.branch?.id)) ||
      held.current === address
    )
      return;
    held.current = address;
    void navigation
      .hold(address, typeof params.branchId === 'string' ? params.branchId : null)
      .catch(() => setIntentFailure(true));
  }, [entry, gate, navigation, path, address, params.branchId, snapshot.branch?.id]);
  useEffect(() => {
    if (!snapshot.accessChanged || !snapshot.branch || snapshot.selfStatus !== 'ready' || !entry)
      return;
    const lostShift =
      (entry.owner === 'shift' || (entry.owner === 'shared' && shell.mode === 'shift')) &&
      snapshot.branch.role !== 'Member' &&
      !snapshot.selfContext?.operatorId;
    if (!canEnter(entry, snapshot.branch.role) || lostShift)
      router.replace(
        nativeHref(
          destinations.find((d) => d.key === homeKey(defaultMode(snapshot.branch!.role)))!.path,
          snapshot.branch!.id,
        ),
      );
  }, [
    snapshot.accessChanged,
    snapshot.branch,
    snapshot.selfStatus,
    snapshot.selfContext,
    entry,
    shell.mode,
    router,
  ]);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (gate === 'allow' && (entry || identityRoute)) {
        void engine
          .verifyEntry({
            selfContext: needsSelfContext,
          })
          .then(() => {
            if (active) setVerifiedEntry(verificationKey);
          })
          .catch(() => {
            if (active) setIntentFailure(true);
          });
      }
      return () => {
        active = false;
      };
    }, [engine, verificationKey, entry, identityRoute, gate, needsSelfContext]),
  );
  useEffect(() => {
    if (gate !== 'allow' || !snapshot.branch || !shell.ready || !LANDINGS.includes(path)) return;
    let active = true;
    const scope = snapshot.scope;
    const branch = snapshot.branch;
    const here = () => engine.getSnapshot().scope === scope && showing.current === path;
    /**
     * The remembered place or the home, dispatched right after a check that this screen still shows.
     * Opened only once its route was dispatched: when the router throws, the landing says it could not
     * open, and a later check of this scope (the screen rendered again, the person trying again)
     * dispatches it again.
     */
    const fallback = () => {
      opened.current = scope;
      try {
        router.replace(
          nativeHref(
            shell.restored?.path ??
              destinations.find((d) => d.key === homeKey(defaultMode(branch.role)))!.path,
            branch.id,
          ),
        );
      } catch {
        opened.current = null;
        setUnopened(true);
      }
    };
    void navigation
      .resolve(async (candidate) => {
        const target = matchDestination(candidate.split('?')[0]!);
        // Resource restoration waits for its feature-owned live resource validator.
        return (
          !!target &&
          canEnter(target, branch.role) &&
          (!target.path.includes(':id') || (await validateResource(engine, candidate)))
        );
      })
      .then(async (intent) => {
        if (!active || engine.getSnapshot().scope !== scope) return;
        // The link resumed goes, and only it: one held since stays for the next check. It opens only if
        // it was still the link held when it went, in the session it was checked in, and while this
        // screen still shows where it was checked: rendering again meanwhile does not stop it, the
        // person going elsewhere does.
        const taken = !!intent && (await navigation.acknowledge(intent, scope));
        if (!here()) return;
        if (intent && taken) {
          opening.current = scope;
          let went = false;
          try {
            went = await shell.navigate(intent.destination, false, true);
          } catch {
            // Not opened, as when the shell opens nothing.
          } finally {
            opening.current = null;
          }
          if (went) {
            opened.current = scope;
            return;
          }
          // Not opened (its shift check failed, the session went offline, the shell refused it): the
          // remembered place or the home opens instead, while this screen still shows.
          if (!here()) return;
        } else if (!active || opening.current === scope || opened.current === scope) return;
        fallback();
      })
      .catch(() => {
        // The link could not be read, checked or taken on the device: as for a link not opened, the
        // remembered place or the home opens instead, saying the link could not be restored, while this
        // screen still shows in that session (its render may not have caught up with either yet).
        if (!active || !here() || opening.current === scope || opened.current === scope) return;
        shell.setNotice('Não foi possível guardar ou restaurar o destino solicitado.');
        fallback();
      });
    return () => {
      active = false;
    };
  }, [
    gate,
    snapshot.branch,
    snapshot.scope,
    shell.ready,
    path,
    navigation,
    engine,
    router,
    shell,
    landAgain,
  ]);
  if (capability)
    return <CapabilityEntry path={path === '/invitation' ? '/invitation' : '/reset-password'} />;
  if (path === '/entrar/esqueci-senha')
    return <ForgotPassword fromProfile={params.section === 'conta'} />;
  if (gate === 'login')
    return <PasswordLogin recovery={deletion ? <DeletionRecovery record={deletion} /> : null} />;
  if (choice.pending !== null && snapshot.user) return <BranchPicker menu={null} />;
  if (gate === 'branch') return <BranchPicker menu={<SessionMenu />} />;
  if (snapshot.status === 'starting' && loginForm(engine).get().pending) return <PasswordLogin />;
  if ((gate === 'loading' || snapshot.status === 'starting') && !keepTimeView && !keepProfileView)
    return (
      <IdentitySheet title={snapshot.status === 'closing' ? 'Saindo…' : 'Verificando sessão…'}>
        <Skeleton />
      </IdentitySheet>
    );
  if (gate === 'recovery' && !keepTimeView && !keepProfileView)
    return (
      <IdentitySheet title="Verifique sua sessão">
        <Notice
          kind="warning"
          title={snapshot.recovery ?? 'Sua sessão precisa ser verificada.'}
          messages={snapshot.messages}
          body={!snapshot.online ? 'Sem conexão. Confira sua rede para continuar.' : undefined}
          actions={<Button label="Verificar sessão" onPress={() => void engine.recover()} />}
        />
        <SessionMenu />
      </IdentitySheet>
    );
  if ((entry || identityRoute) && gate === 'allow' && verifiedEntry !== verificationKey)
    return (
      <IdentitySheet title="Verificando destino…">
        <Skeleton />
      </IdentitySheet>
    );
  if (picker) return <BranchPicker menu={<SessionMenu />} />;
  if (profileRoute) {
    const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));
    const title =
      path === '/conta/excluir'
        ? 'Excluir conta'
        : path === '/conta'
          ? 'Minha conta'
          : 'Alterar senha';
    const contents =
      path === '/conta/excluir' ? (
        deletion ? (
          <DeletionRecovery record={deletion} />
        ) : (
          <DeleteAccount goBack={goBack} />
        )
      ) : path === '/conta' ? (
        <Profile />
      ) : (
        <ChangePassword goBack={goBack} />
      );
    return snapshot.branch ? (
      <BranchFrame title={title} sessionPaused={gate !== 'allow'}>
        <PageHeader
          title={title}
          context={path === '/conta/senha' ? snapshot.user?.email : undefined}
          origin={{ label: path === '/conta' ? 'tela anterior' : 'minha conta', onPress: goBack }}
        />
        {contents}
      </BranchFrame>
    ) : (
      <IdentitySheet title={title}>
        {contents}
        {path === '/conta' ? <Button label="Voltar" variant="link" onPress={goBack} /> : null}
      </IdentitySheet>
    );
  }
  if (identityAvailability) {
    if (path === '/plataforma' && platformGate(snapshot) !== 'allow')
      return (
        <IdentitySheet title="Acesso não permitido">
          <Notice kind="danger" title="Sua conta não tem acesso à Plataforma." />
          <Button label="Voltar" onPress={() => router.replace('/')} />
        </IdentitySheet>
      );
    return (
      <IdentitySheet title="Plataforma">
        <Notice
          kind="info"
          title="A administração da plataforma não está disponível no aplicativo móvel."
        />
        <Button
          label="Voltar"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        />
        <SessionMenu />
      </IdentitySheet>
    );
  }
  if (!snapshot.branch || !snapshot.clock)
    return (
      <IdentitySheet title="Escolha a filial">
        <Skeleton />
      </IdentitySheet>
    );
  if (params.branchId && params.branchId !== snapshot.branch.id)
    return (
      <IdentitySheet title="Filial diferente">
        <Notice
          kind="warning"
          title="Este destino pertence a outra filial."
          body="Escolha a filial do destino antes de continuar."
        />
        <Button label="Escolher filial" onPress={() => void shell.switchBranch(true)} />
      </IdentitySheet>
    );
  if (!entry && !LANDINGS.includes(path))
    return (
      <BranchFrame title="Página não encontrada">
        <Notice kind="info" title="Este destino não existe." />
        <Button label="Voltar ao início" onPress={() => router.replace('/')} />
      </BranchFrame>
    );
  if (entry && !canEnter(entry, snapshot.branch.role))
    return (
      <BranchFrame title="Acesso não permitido">
        <Notice kind="danger" title="Seu perfil não tem acesso a este destino." />
        <Button label="Voltar ao início" onPress={() => router.replace('/')} />
      </BranchFrame>
    );
  if (!entry || !shell.ready)
    return (
      <IdentitySheet title="Abrindo…">
        {unopened ? (
          <Notice
            kind="warning"
            title="Não foi possível abrir a tela."
            actions={
              <Button
                label="Tentar novamente"
                testID="landing-retry"
                onPress={() => {
                  setUnopened(false);
                  setLandAgain((times) => times + 1);
                }}
              />
            }
          />
        ) : (
          <Skeleton />
        )}
      </IdentitySheet>
    );
  const ownShift = entry.owner === 'shift' || (entry.owner === 'shared' && shell.mode === 'shift');
  const header = (
    <PageHeader
      key="screen-header"
      title={entry.title}
      focusOnMount
      scopeFromContent
      context={ownShift ? 'Meu turno' : undefined}
      origin={
        entry.key !== homeKey(shell.mode)
          ? {
              label:
                matchDestination(
                  (shell.origins.at(-1) ?? fallbackPath(entry, shell.mode)).split('?')[0]!,
                )?.title ?? 'início',
              onPress: () => void shell.back(),
            }
          : undefined
      }
    />
  );
  if (
    ownShift &&
    !keepTimeView &&
    (snapshot.selfStatus === 'checking' || snapshot.selfStatus === 'idle')
  )
    return (
      <BranchFrame title={entry.title}>
        {header}
        <Skeleton label="Verificando seu vínculo…" />
      </BranchFrame>
    );
  const linked = Boolean(snapshot.selfContext?.operatorId);
  return (
    <BranchFrame title={entry.title} sessionPaused={pauseTimeView}>
      {intentFailure ? (
        <Notice
          kind="warning"
          title="Não foi possível guardar ou restaurar o destino solicitado."
        />
      ) : null}
      {header}
      {ownShift && snapshot.selfStatus === 'failed' ? (
        <Notice
          kind="warning"
          title="Não foi possível verificar seu vínculo nesta filial."
          messages={snapshot.selfMessages}
          actions={
            <Button label="Verificar novamente" onPress={() => void engine.recheckSelfContext()} />
          }
        />
      ) : ownShift &&
        !linked &&
        !(
          snapshot.branch.role === 'Member' &&
          ['my-transactions', 'my-hours', 'clients'].includes(entry.key)
        ) ? (
        <>
          <EmptyState
            kind="setup-needed"
            statement="Seu login ainda não está vinculado a um operador."
            explanation={
              snapshot.branch.role === 'Member'
                ? 'Peça à administração da filial para conferir seu vínculo e as contas atribuídas.'
                : 'Para usar Meu turno, seu login precisa estar vinculado a um operador ativo desta filial. Seu perfil e os acessos de Gestão permanecem disponíveis. Vincule seu login em Operadores e atribua uma conta em Contas dos operadores.'
            }
          />
          {snapshot.branch.role === 'Member' ? (
            <OwnOperatorLinkRequest />
          ) : (
            <>
              <Button
                label="Ir para Operadores"
                onPress={() => void shell.navigate('/gestao/operadores')}
              />
              <Button
                label="Contas dos operadores"
                variant="secondary"
                onPress={() => void shell.navigate('/gestao/contas-dos-operadores')}
              />
              <Button
                label="Voltar para a fila de trabalho"
                variant="link"
                onPress={() => void shell.navigate('/gestao/fila')}
              />
            </>
          )}
        </>
      ) : (
        <>
          {entry.key === 'today' && snapshot.branch.role === 'Member' ? (
            <OwnOperatorLinkRequest />
          ) : null}
          {ownShift &&
          !isDaySurface(entry.key) &&
          !snapshot.selfContext?.availableAccounts.some((a) => a.accountType === 'Terminal') ? (
            <Notice
              kind="info"
              title="Seu operador ainda não tem uma conta disponível."
              body="Peça à administração da filial para conferir as contas atribuídas."
            />
          ) : null}
          <>
            {isDaySurface(entry.key) ? (
              <DaySurface key={path} destination={entry.key} preserveVerifiedView={keepTimeView} />
            ) : isTimeSurface(entry.key) ? (
              <TimeSurface
                key={entry.key === 'time-detail' ? path : address}
                destination={entry.key}
                preserveVerifiedView={keepTimeView}
              />
            ) : isAdminSurface(entry.key) ? (
              <AdminSurface
                key={path}
                destination={entry.key}
                preserveVerifiedView={keepTimeView}
              />
            ) : isManagerSurface(entry.key) ? (
              <ManagerSurface
                key={entry.key === 'approval' ? path : address}
                destination={entry.key}
                preserveVerifiedView={keepTimeView}
              />
            ) : isReportSurface(entry.key) ? (
              <ReportSurface
                key={entry.path.includes(':') ? path : entry.key}
                destination={entry.key}
                preserveVerifiedView={keepTimeView}
              />
            ) : isLedgerSurface(entry.key) ? (
              <LedgerSurface
                key={
                  ['edit', 'plan', 'statement', 'payment'].includes(entry.key) ? path : entry.key
                }
                destination={entry.key}
                preserveVerifiedView={keepTimeView}
              />
            ) : (
              <Availability title={entry.title.toLowerCase()} />
            )}
          </>
        </>
      )}
    </BranchFrame>
  );
}
export function Availability({ title }: { title: string }) {
  return (
    <Notice
      kind="info"
      title="Esta função estará disponível em uma próxima etapa."
      body={`Os dados e as ações de ${title} ainda não estão disponíveis neste aplicativo.`}
    />
  );
}
function BranchFrame({
  title,
  children,
  sessionPaused = false,
}: {
  title: string;
  children: ReactNode;
  sessionPaused?: boolean;
}) {
  const { snapshot, engine, store } = useSession();
  const shell = useShell();
  const { colors } = useTheme();
  const client = useScopedApiClient();
  const branches = useGetBranchMyBranches({
    request: { client },
    query: {
      enabled: snapshot.status === 'branch' && snapshot.online && snapshot.foreground,
      retry: false,
    },
  });
  const [drawer, setDrawer] = useState(false);
  const [more, setMore] = useState(false);
  const [retained, setRetained] = useState<boolean | null>(false);
  const trigger = useRef<View>(null);
  const path = usePathname();
  // A renewal covers the screen for a moment and the field keeps the keyboard. A session that waits
  // for the person puts it away: it would hide the button that verifies the session.
  const verifying = snapshot.status === 'recovering' || snapshot.selfStatus === 'checking';
  useEffect(() => {
    if (sessionPaused && !verifying) Keyboard.dismiss();
  }, [sessionPaused, verifying]);
  useEffect(() => {
    let active = true;
    void store
      .inspectOwnWork()
      .then((review) => {
        if (active) setRetained(review.drafts + review.operations > 0);
      })
      .catch(() => {
        if (active) setRetained(null);
      });
    return () => {
      active = false;
    };
  }, [store, path, snapshot.scope]);
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (sessionPaused) {
          Keyboard.dismiss();
          return true;
        }
        if (Keyboard.isVisible()) {
          Keyboard.dismiss();
          return true;
        }
        if (drawer) {
          setDrawer(false);
          return true;
        }
        const entry = matchDestination(path);
        if (entry && entry.key !== homeKey(shell.mode)) {
          shell.back();
          return true;
        }
        return false;
      });
      return () => sub.remove();
    }, [path, drawer, shell, sessionPaused]),
  );
  const alerts = [
    ...(snapshot.recovery || snapshot.selfStatus === 'failed'
      ? [
          {
            key: 'session',
            title: snapshot.recovery ?? 'Não foi possível verificar seu vínculo nesta filial.',
            action: <Button label="Verificar sessão" onPress={() => void engine.recover()} />,
          },
        ]
      : []),
    ...(snapshot.dayChanged
      ? [
          {
            key: 'day',
            title: 'A data da filial mudou. Confira os dados antes de continuar.',
            action: <Button label="Entendi" onPress={() => engine.acknowledgeDayChange()} />,
          },
        ]
      : []),
    ...(retained !== false
      ? [
          {
            key: 'retained',
            title:
              retained === null
                ? 'Não foi possível conferir as alterações guardadas neste dispositivo.'
                : 'Há alterações ou operações guardadas neste dispositivo — ainda não confirmadas no servidor.',
            action: undefined,
          },
        ]
      : []),
  ];
  const role = snapshot.branch!.role;
  const mode = shell.mode;
  const context = (
    <View style={{ gap: spacing.stack.sm }}>
      <AppText variant="body-strong">{snapshot.branch!.name}</AppText>
      <AppText>
        {roleLabels[role]} · {mode === 'management' ? 'Gestão' : 'Meu turno'}
      </AppText>
      <AppText variant="helper">{snapshot.user?.name}</AppText>
      <AppText variant="helper">
        {snapshot.clock ? formatWallDateTime(snapshot.clock.branchLocalDateTime) : '—'} · horário da
        filial
      </AppText>
    </View>
  );
  return (
    <SurfacePauseProvider value={!sessionPaused ? null : verifying ? 'verifying' : 'waiting'}>
      <PausedReason.Provider value={pausedReason(snapshot)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.sem.background }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.inline.sm,
              minHeight: spacing.size['topbar-min'],
              paddingHorizontal: spacing.page['inline-compact'],
              backgroundColor: colors.sem.topbar.bg,
              borderBottomWidth: spacing.size['border-width'],
              borderBottomColor: colors.sem.topbar.border,
            }}
          >
            <TopBarAction
              ref={trigger}
              label="Menu"
              testID="navigation-menu"
              onPress={() => setDrawer(true)}
            >
              <Glyph name="menu" color={colors.sem.text.secondary} />
              {/* The bar stops growing at 200% text: beyond that, iOS accessibility sizes left the
                title a column narrower than one word ("Alter / ar s…"). */}
              <AppText variant="label" maxFontSizeMultiplier={2}>
                Menu
              </AppText>
            </TopBarAction>
            <AppText
              variant="label"
              numberOfLines={2}
              align="center"
              maxFontSizeMultiplier={2}
              style={{ flex: 1 }}
            >
              {title}
            </AppText>
            <SessionMenu avatar suspended={sessionPaused} />
          </View>
          <ScreenScroll
            testID="branch-content"
            style={{ opacity: sessionPaused ? 0 : 1 }}
            // The cover below takes every touch. iOS takes the keyboard from a field whose view stops
            // accepting touches, so what is typed during the renewal would be lost.
            pointerEvents={sessionPaused && Platform.OS !== 'ios' ? 'none' : 'auto'}
            accessibilityElementsHidden={sessionPaused}
            importantForAccessibility={sessionPaused ? 'no-hide-descendants' : 'auto'}
            contentContainerStyle={{
              padding: spacing.page['inline-compact'],
              gap: spacing.stack.md,
            }}
          >
            {(more ? alerts : alerts.slice(0, 2)).map((alert) => (
              <Notice
                key={alert.key}
                kind="warning"
                blocking={false}
                title={alert.title}
                actions={alert.action}
              />
            ))}
            {alerts.length > 2 ? (
              <Button
                label={more ? 'Menos avisos' : `+${alerts.length - 2} avisos`}
                variant="link"
                onPress={() => setMore(!more)}
              />
            ) : null}
            {snapshot.accessChanged ? (
              <Notice
                kind="info"
                title="Seu acesso nesta filial mudou. Confira os dados antes de continuar."
                actions={
                  <Button
                    label="Entendi a mudança de acesso"
                    onPress={() => engine.acknowledgeAccessChange()}
                  />
                }
              />
            ) : null}
            {shell.notice ? (
              <Notice kind="info" title={shell.notice} onDismiss={() => shell.setNotice(null)} />
            ) : null}
            <PageScopeProvider>{children}</PageScopeProvider>
          </ScreenScroll>
          {sessionPaused ? (
            <View
              testID="time-session-pause"
              accessibilityViewIsModal
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: 0,
                right: 0,
                zIndex: layer.dialog,
                backgroundColor: colors.sem.background,
                padding: spacing.inset.panel,
                gap: spacing.stack.md,
                justifyContent: 'center',
              }}
            >
              <AppText variant="section-title">
                {snapshot.status === 'recovering' ? 'Verificando sessão…' : 'Verifique sua sessão'}
              </AppText>
              {verifying ? (
                <Skeleton label="Verificando seu acesso…" />
              ) : (
                <Notice
                  kind="warning"
                  title={snapshot.recovery ?? 'Sua sessão precisa ser verificada.'}
                  messages={snapshot.messages}
                  actions={
                    <Button label="Verificar sessão" onPress={() => void engine.recover()} />
                  }
                />
              )}
              {/* The account menu of a paused session opens over this cover. */}
              <SurfacePauseProvider value={null}>
                <SessionMenu />
              </SurfacePauseProvider>
            </View>
          ) : null}
          <Overlay
            visible={drawer && !sessionPaused}
            title="Menu"
            variant="drawer"
            returnFocus={trigger}
            onDismiss={() => setDrawer(false)}
          >
            {context}
            {(branches.data?.data.branches.length ?? 0) > 1 ? (
              <Button
                label="Trocar filial"
                onPress={() => {
                  setDrawer(false);
                  void shell.switchBranch();
                }}
              />
            ) : null}
            <View
              style={{
                backgroundColor: colors.sem.nav.bg,
                padding: spacing.inset.panel,
                gap: spacing.stack.sm,
              }}
            >
              {menuDestinations(role, mode).map((destination, index, items) => {
                const group =
                  mode === 'shift' && destination.owner === 'shared'
                    ? 'Meu turno'
                    : destination.group;
                const previous = items[index - 1];
                const previousGroup =
                  previous && mode === 'shift' && previous.owner === 'shared'
                    ? 'Meu turno'
                    : previous?.group;
                const resolved = destination.path
                  .replace(':year', snapshot.clock!.branchLocalDate.slice(0, 4))
                  .replace(':month', String(Number(snapshot.clock!.branchLocalDate.slice(5, 7))));
                return (
                  <View key={destination.key}>
                    {group !== previousGroup ? (
                      <AppText
                        variant="overline"
                        color={colors.sem.nav['text-muted']}
                        accessibilityRole="header"
                      >
                        {group}
                      </AppText>
                    ) : null}
                    <NavigationRow
                      title={destination.title}
                      selected={resolved === path}
                      onPress={() => {
                        setDrawer(false);
                        void shell.navigate(resolved);
                      }}
                    />
                  </View>
                );
              })}
            </View>
            <SessionMenu suspended={sessionPaused} />
          </Overlay>
        </SafeAreaView>
      </PausedReason.Provider>
    </SurfacePauseProvider>
  );
}

function NavigationRow({
  title,
  selected,
  onPress,
}: {
  title: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const [focused, handlers] = useFocusState();
  return (
    <PressableBox
      accessibilityRole="link"
      accessibilityLabel={title}
      accessibilityState={{ selected }}
      onPress={onPress}
      {...handlers}
      style={(pressed) => ({
        minHeight: spacing.size['touch-target-comfortable'],
        padding: spacing.inline.md,
        justifyContent: 'center',
        borderLeftWidth: spacing.size['marker-width'],
        borderLeftColor: selected ? colors.sem.nav.marker : colors.sem.nav.bg,
        backgroundColor: selected
          ? colors.sem.nav.active
          : pressed
            ? colors.sem.nav.hover
            : colors.sem.nav.bg,
      })}
    >
      <AppText color={colors.sem.nav['text-strong']} wholeWords>
        {title}
      </AppText>
      <FocusRing visible={focused} onNavigation />
    </PressableBox>
  );
}
