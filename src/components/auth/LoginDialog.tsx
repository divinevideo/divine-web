import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Warning as AlertTriangle, Cloud, Key as KeyRound, Shield, QrCode, AppleLogo, GoogleLogo } from '@phosphor-icons/react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getProductAnalyticsUtm, trackProductEvent } from '@/lib/analyticsClient';
import { buildLoginRedirect, buildSignupRedirect, type LoginProvider } from '@/lib/divineLogin';
import { getStoredLocalNsecLogin } from '@/lib/localNsecAccount';
import { isMinorKeyHandoverRestricted } from '@/lib/protectedMinor';
import { cn } from '@/lib/utils';
import { useLoginActions } from '@/hooks/useLoginActions';
import { useProtectedMinorStatus } from '@/hooks/useProtectedMinorStatus';

import { KeySignIn } from './KeySignIn';
import { SignerPairing } from './SignerPairing';
import LocalNsecBanner from './LocalNsecBanner';
import WebAccountSignInForm from './WebAccountSignInForm';

interface LoginDialogProps {
  initialTab?: AuthTab;
  isOpen: boolean;
  onClose: () => void;
  onLogin: () => void;
}

type AuthTab = 'register' | 'signin';

const validateBunkerUri = (uri: string) => uri.startsWith('bunker://');

/** Host of a NIP-46 challenge URL, so the user can see where a link they were
 *  handed by a remote signer actually leads. Null if it will not parse. */
const getChallengeHost = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

const LoginDialog: React.FC<LoginDialogProps> = ({ initialTab = 'signin', isOpen, onClose, onLogin }) => {
  const { t } = useTranslation();
  const [pairing, setPairing] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [bunkerError, setBunkerError] = useState<string | null>(null);
  const [bunkerUri, setBunkerUri] = useState('');
  const [bunkerAuthUrl, setBunkerAuthUrl] = useState<string | null>(null);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [isLoginLoading, setIsLoginLoading] = useState(false);
  const [storedLocalNsec, setStoredLocalNsec] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AuthTab>(initialTab);
  const registrationRecordedRef = useRef(false);
  const login = useLoginActions();
  const { state: protectedMinorState } = useProtectedMinorStatus();
  // #182: while a protected-minor session is active (or its status is still
  // unknown — fail closed), this dialog must not surface raw-key affordances:
  // no nsec/key-file/bunker/extension import (the stored-nsec backup banner
  // gates itself). Signed-out visitors have no session token and resolve
  // not_protected, so the ordinary login paths are unaffected.
  const keyHandoverRestricted = isMinorKeyHandoverRestricted(protectedMinorState);
  // #182 command-boundary re-check (mirrors the divine-mobile #5991 review
  // finding): the render gates below hide the import affordances, but pending
  // continuations (a key import, a decryption worker, an
  // open native file picker) capture their closures before a live status
  // check can resolve `protected` mid-interaction. The ref always holds the
  // latest verdict so each signer-swap re-checks when it actually runs.
  const keyHandoverRestrictedRef = useRef(false);
  // LoginArea toggles isOpen, but leaving Connected accounts unmounts the dialog.
  const isOpenRef = useRef(isOpen);
  const bunkerAttemptRef = useRef(0);

  useLayoutEffect(() => {
    const attempts = bunkerAttemptRef;
    return () => {
      attempts.current++;
    };
  }, []);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);
  keyHandoverRestrictedRef.current = keyHandoverRestricted;

  const recordRegistrationStarted = () => {
    if (registrationRecordedRef.current) return;

    registrationRecordedRef.current = true;
    const pathname = window.location.pathname;
    const entryPoint = pathname === '/' ? 'landing' : 'unknown';
    void trackProductEvent('registration_started', {
      entry_point: entryPoint,
      ...getProductAnalyticsUtm(),
    });
  };

  useEffect(() => {
    if (!isOpen) {
      setPairing(false);
      registrationRecordedRef.current = false;
      return;
    }
    if (initialTab === 'register') recordRegistrationStarted();
  }, [initialTab, isOpen]);

  // The render-side gates below stay closed synchronously; this only clears the
  // stale toggle state so the disclosure doesn't pop back open unprompted if
  // the restriction later lifts (e.g. a transient unknown that resolves).
  useEffect(() => {
    if (keyHandoverRestricted) {
      setPairing(false);
      setAdvancedOpen(false);
    }
  }, [keyHandoverRestricted]);

  useEffect(() => {
    if (!isOpen) {
      // Retire any in-flight bunker attempt on close. Checking `isOpenRef`
      // alone is not enough: this effect re-arms it when the dialog is reopened
      // later, so an approval the user abandoned would land against a guard
      // that passes again. Bumping the counter means a superseded attempt can
      // never become current, whatever happens to `isOpen` afterwards, and it
      // also stops a stale challenge writing into the fresh dialog's state.
      bunkerAttemptRef.current++;
      return;
    }

    setAdvancedOpen(false);
    setBunkerError(null);
    setBunkerUri('');
    setBunkerAuthUrl(null);
    setGeneralError(null);
    setIsLoginLoading(false);
    setStoredLocalNsec(getStoredLocalNsecLogin()?.data.nsec ?? null);
    setActiveTab(initialTab);
  }, [initialTab, isOpen]);

  const handleExtensionLogin = async () => {
    if (keyHandoverRestrictedRef.current) return;
    setIsLoginLoading(true);
    setGeneralError(null);

    try {
      if (!('nostr' in window)) {
        throw new Error(t('loginDialog.errorExtensionNotFound'));
      }

      // The pre-click ref check above goes stale while the extension prompt is
      // open; the beforeCommit guard re-checks at the moment the signer would
      // be committed. Not committed → stop silently, like the nsec path.
      const committed = await login.extension({
        beforeCommit: () => !keyHandoverRestrictedRef.current,
      });
      if (!committed) return;
      onLogin();
      onClose();
    } catch (caughtError) {
      setGeneralError(caughtError instanceof Error ? caughtError.message : t('loginDialog.errorExtensionLoginFailed'));
    } finally {
      setIsLoginLoading(false);
    }
  };

  const handleKeyLogin = (key: string) => {
    if (keyHandoverRestrictedRef.current || !isOpenRef.current) return;
    login.nsec(key);
    onLogin();
    onClose();
  };

  const handleBunkerLogin = async () => {
    if (!bunkerUri.trim()) {
      setBunkerError(t('loginDialog.errorBunkerRequired'));
      return;
    }

    if (!validateBunkerUri(bunkerUri)) {
      setBunkerError(t('loginDialog.errorBunkerInvalid'));
      return;
    }

    if (keyHandoverRestrictedRef.current) return;
    setIsLoginLoading(true);
    setBunkerError(null);
    setBunkerAuthUrl(null);

    const attempt = ++bunkerAttemptRef.current;
    const isCurrentAttempt = () => attempt === bunkerAttemptRef.current;

    try {
      // Same commit-boundary re-check as the extension path: the pre-click
      // check goes stale while the bunker connect is pending.
      const committed = await login.bunker(bunkerUri, {
        // A NIP-46 handshake can sit unresolved indefinitely while the user
        // approves out of band. Closing the dialog, leaving the page or starting
        // a new attempt must invalidate the old approval.
        beforeCommit: () =>
          !keyHandoverRestrictedRef.current && isOpenRef.current && isCurrentAttempt(),
        // The signer wants the user to approve in its own UI. We open a tab
        // for them; keep the URL around in case the popup was blocked.
        onAuthChallenge: ({ url, opened }) => {
          if (url && !opened && isCurrentAttempt()) setBunkerAuthUrl(url);
        },
      });
      if (!committed) return;
      onLogin();
      onClose();
      setBunkerUri('');
      setBunkerAuthUrl(null);
    } catch {
      if (isCurrentAttempt()) setBunkerError(t('loginDialog.errorBunkerConnectFailed'));
    } finally {
      // A superseded attempt settling must not clear the spinner belonging to
      // the attempt the user is actually waiting on.
      if (isCurrentAttempt()) setIsLoginLoading(false);
    }
  };

  const continueHosted = async (provider?: LoginProvider) => {
    setAdvancedOpen(false);
    setGeneralError(null);
    setIsLoginLoading(true);
    const register = activeTab === 'register';
    try {
      const returnPath = `${window.location.pathname}${window.location.search}`;
      const buildRedirect = register ? buildSignupRedirect : buildLoginRedirect;
      const redirect = await buildRedirect({ returnPath, provider });
      window.location.assign(redirect.url);
    } catch (caughtError) {
      const fallback = register ? t('loginDialog.errorSignUpStartFailed') : t('loginDialog.errorSignInStartFailed');
      setGeneralError(caughtError instanceof Error ? caughtError.message : fallback);
      setIsLoginLoading(false);
    }
  };

  const handleAuthTabChange = (value: string) => {
    const nextTab = value === 'signin' ? 'signin' : 'register';
    setActiveTab(nextTab);
    if (nextTab === 'register') recordRegistrationStarted();
    setGeneralError(null);

    if (nextTab !== 'signin') {
      setPairing(false);
      setAdvancedOpen(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn('max-h-[90dvh] max-w-[95vw] overflow-y-auto rounded-2xl p-0 sm:max-w-md')}>
        <DialogHeader className="space-y-2 px-6 pb-1 pt-6">
          <DialogTitle className="sr-only">{t('loginDialog.title')}</DialogTitle>
          <DialogDescription className="text-center text-base font-medium text-foreground">
            {t('loginDialog.heading')}
          </DialogDescription>
          <p className="text-center text-sm text-muted-foreground">
            {pairing ? t('loginDialog.pairSigner') : activeTab === 'register'
              ? t('loginDialog.subtitleCreate')
              : t('loginDialog.subtitleSignIn')}
          </p>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-6 pt-2">
          {/* #182: the banner gates itself for protected minors. It must render
              unconditionally here so a restricted flip keeps it mounted
              (rendering null) and its command-boundary re-checks stay live; a
              gate at this level would unmount it mid-flight (dcadenas review
              on #476). */}
          {storedLocalNsec ? <LocalNsecBanner nsec={storedLocalNsec} /> : null}

          {generalError ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{generalError}</AlertDescription>
            </Alert>
          ) : null}

          {pairing && isOpen && !keyHandoverRestricted && (
            <SignerPairing
              onCancel={() => setPairing(false)}
              onConfirm={(account) => {
                if (!login.pairedSigner(account, {
                  beforeCommit: () => isOpenRef.current && !keyHandoverRestrictedRef.current,
                })) return;
                onLogin();
                onClose();
              }}
            />
          )}
          <Tabs hidden={pairing} className="space-y-4" onValueChange={handleAuthTabChange} value={activeTab}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="register">{t('loginDialog.tabRegister')}</TabsTrigger>
              <TabsTrigger value="signin">{t('loginDialog.tabSignIn')}</TabsTrigger>
            </TabsList>

            <div className="space-y-2">
              <Button className="w-full rounded-full" variant="outline" disabled={isLoginLoading} onClick={() => continueHosted('apple')}>
                <AppleLogo weight="fill" className="mr-2 h-5 w-5" />
                {t('loginDialog.provider', { provider: 'Apple' })}
              </Button>
              <Button className="w-full rounded-full" variant="outline" disabled={isLoginLoading} onClick={() => continueHosted('google')}>
                <GoogleLogo className="mr-2 h-5 w-5" />
                {t('loginDialog.provider', { provider: 'Google' })}
              </Button>
            </div>

            <TabsContent className="space-y-4" value="register">
              <Button className="w-full rounded-full py-3" disabled={isLoginLoading} onClick={() => continueHosted()}>
                {isLoginLoading ? t('loginDialog.creatingAccount') : t('loginDialog.createAccountButton')}
              </Button>
            </TabsContent>

            <TabsContent className="space-y-4" value="signin">
              <WebAccountSignInForm
                advancedOpen={advancedOpen}
                isLoading={isLoginLoading}
                onContinue={() => continueHosted()}
                onToggleAdvanced={() => setAdvancedOpen((current) => !current)}
                showNostrOptions={!keyHandoverRestricted}
              />

              <Collapsible open={advancedOpen && !keyHandoverRestricted}>
                <CollapsibleContent className="space-y-4 pt-2">
                  <Button className="w-full" variant="outline" disabled={isLoginLoading} onClick={() => setPairing(true)}>
                    <QrCode className="mr-2 h-5 w-5" />
                    {t('loginDialog.pairSigner')}
                  </Button>
                  <Tabs className="w-full" defaultValue="extension">
                    <TabsList className="grid w-full grid-cols-3 rounded-lg bg-muted">
                      <TabsTrigger className="flex items-center gap-2" value="extension">
                        <Shield className="h-4 w-4" />
                        <span className="hidden sm:inline">{t('loginDialog.tabExtension')}</span>
                        <span className="sm:hidden">{t('loginDialog.tabExtensionShort')}</span>
                      </TabsTrigger>
                      <TabsTrigger className="flex items-center gap-2" value="key">
                        <KeyRound className="h-4 w-4" />
                        <span>{t('loginDialog.tabKey')}</span>
                      </TabsTrigger>
                      <TabsTrigger className="flex items-center gap-2" value="bunker">
                        <Cloud className="h-4 w-4" />
                        <span className="hidden sm:inline">{t('loginDialog.tabBunker')}</span>
                        <span className="sm:hidden">{t('loginDialog.tabBunkerShort')}</span>
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent className="space-y-3 pt-4" value="extension">
                      <div className="space-y-3 rounded-2xl bg-muted p-4 text-center">
                        <p className="text-sm text-muted-foreground">
                          {t('loginDialog.extensionHelper')}
                        </p>
                        <Button className="w-full rounded-full py-4" disabled={isLoginLoading} onClick={handleExtensionLogin}>
                          {isLoginLoading ? t('loginDialog.loggingIn') : t('loginDialog.extensionButton')}
                        </Button>
                      </div>
                    </TabsContent>

                    <TabsContent className="space-y-4 pt-4" value="key">
                      {isOpen && !pairing && advancedOpen && !keyHandoverRestricted && (
                        <KeySignIn disabled={isLoginLoading} onImport={handleKeyLogin} />
                      )}
                    </TabsContent>

                    <TabsContent className="space-y-4 pt-4" value="bunker">
                      <div className="space-y-2">
                        <label className="text-sm font-medium" htmlFor="bunkerUri">
                          {t('loginDialog.bunkerLabel')}
                        </label>
                        <Input
                          autoComplete="off"
                          id="bunkerUri"
                          onChange={(event) => {
                            setBunkerUri(event.target.value);
                            setBunkerError(null);
                          }}
                          placeholder={t('loginDialog.bunkerPlaceholder')}
                          value={bunkerUri}
                        />
                        {bunkerError ? <p className="text-sm text-red-500">{bunkerError}</p> : null}
                        {bunkerAuthUrl ? (
                          <div className="space-y-1 text-sm">
                            <p className="text-muted-foreground">{t('loginDialog.bunkerAuthPrompt')}</p>
                            <a
                              className="font-medium underline underline-offset-2"
                              href={bunkerAuthUrl}
                              rel="noopener noreferrer"
                              target="_blank"
                            >
                              {t('loginDialog.bunkerAuthLink')}
                            </a>
                            {/* The remote signer chooses this URL, so show where
                                the link actually goes rather than hiding an
                                arbitrary destination behind our own wording.
                                A hostname is data, not copy, so no locale
                                needs updating. */}
                            {getChallengeHost(bunkerAuthUrl) ? (
                              <span className="ml-1 text-muted-foreground break-all">
                                ({getChallengeHost(bunkerAuthUrl)})
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <Button
                        className="w-full rounded-full py-4"
                        disabled={isLoginLoading || !bunkerUri.trim()}
                        onClick={handleBunkerLogin}
                      >
                        {isLoginLoading ? t('loginDialog.connecting') : t('loginDialog.bunkerButton')}
                      </Button>
                    </TabsContent>
                  </Tabs>
                </CollapsibleContent>
              </Collapsible>
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default LoginDialog;
