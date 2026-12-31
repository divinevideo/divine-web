// ABOUTME: Settings page for NIP-39 external identity verification (linked accounts)
// ABOUTME: Manage linked platform accounts with proof verification and publishing

import { useState, useCallback, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { buildProofStatement, useExternalIdentities, SUPPORTED_PLATFORMS, verifyIdentityClaim, type ExternalIdentity } from '@/hooks/useExternalIdentities';
import { useNip05Validation } from '@/hooks/useNip05Validation';
import { useAddIdentity, useRemoveIdentity } from '@/hooks/usePublishIdentity';
import { API_CONFIG } from '@/config/api';
import { getDivineNip05Info } from '@/lib/nip05Utils';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { InstagramLogo, ShareNetwork, Key, LinkSimple as Link2, Plus, Trash as Trash2, PencilSimple as Pencil, CheckCircle as CheckCircle2, Warning as AlertTriangle, CircleNotch as Loader2, ArrowSquareOut as ExternalLink, GithubLogo as Github, ChatCircle as MessageCircle, At as AtSign, Shield, Copy, Check, X, ArrowLeft } from '@phosphor-icons/react';
import { useToast } from '@/hooks/useToast';
import { nip19 } from 'nostr-tools';
import { isDiscordMessageLink } from '@/lib/discordProof';
import { DIVINE_LOGIN_ORIGIN } from '@/lib/divineLoginOrigin';
import { tidyYouTubeIdentity } from '@/lib/youtubeIdentity';
import {
  isValidIdentity,
  isValidVerifierPlatform,
  tidyIdentity,
  validateExternalIdentityClaim,
} from '@/lib/externalIdentityValidation';
import { canonicalPlatform } from '@/lib/identityPlatform';

// X/Twitter icon (simple)
function XIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

// Bluesky butterfly icon
function BlueskyIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 10.8c-1.087-2.114-4.046-6.053-6.798-7.995C2.566.944 1.561 1.266.902 1.565.139 1.908 0 3.08 0 3.768c0 .69.378 5.65.624 6.479.785 2.643 3.593 3.519 6.178 3.229-3.782.483-7.96 1.692-5.062 5.979 2.56 3.783 4.462 2.05 6.26-1.025 1.612-2.754 2-4.238 2-4.238s.388 1.484 2 4.238c1.798 3.075 3.7 4.808 6.26 1.025 2.898-4.287-1.28-5.496-5.062-5.979 2.585.29 5.393-.586 6.178-3.229C19.622 9.418 20 4.458 20 3.768c0-.689-.139-1.861-.902-2.203-.659-.3-1.664-.62-4.3 1.24C12.046 4.747 9.087 8.686 8 10.8h4z" />
    </svg>
  );
}

// Discord icon
function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

function YouTubeIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.7 31.7 0 0 0 0 12a31.7 31.7 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.7 31.7 0 0 0 24 12a31.7 31.7 0 0 0-.5-5.8zM9.6 15.6V8.4l6.2 3.6-6.2 3.6z" />
    </svg>
  );
}

function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M16.7 3.3c.8 2 2.4 3.3 4.5 3.6v3.1a7.7 7.7 0 0 1-4.2-1.3v7.1a6.3 6.3 0 1 1-5.4-6.2v3.2a3.2 3.2 0 1 0 2.2 3V.8h2.9v2.5z" />
    </svg>
  );
}

const PLATFORM_ICONS: Record<string, React.ReactNode> = {
  github: <Github className="h-5 w-5" />,
  twitter: <XIcon className="h-5 w-5" />,
  mastodon: <AtSign className="h-5 w-5" />,
  telegram: <MessageCircle className="h-5 w-5" />,
  bluesky: <BlueskyIcon className="h-5 w-5" />,
  discord: <DiscordIcon className="h-5 w-5" />,
  youtube: <YouTubeIcon className="h-5 w-5" />,
  instagram: <InstagramLogo className="h-5 w-5" />,
  tiktok: <TikTokIcon className="h-5 w-5" />,
};

const PROOF_PLACEHOLDERS: Record<string, string> = {
  github: 'https://gist.github.com/you/abc123',
  twitter: 'https://x.com/you/status/123456789',
  mastodon: 'https://mastodon.social/@you/123456789',
  telegram: 'https://t.me/channelname/123',
  bluesky: 'https://bsky.app/profile/you/post/abc123',
  discord: 'https://discord.com/channels/.../.../...',
  youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  tiktok: 'https://www.tiktok.com/@you/video/123456789',
};

/**
 * Extract identity and proof from a URL, or return input as proof only.
 * `savedAccount` is the account of the entry being edited.
 */
function extractFromUrl(
  platform: string,
  input: string,
  savedAccount = '',
): { identity?: string; proof: string } {
  const trimmed = input.trim();
  try {
    const url = new URL(trimmed);
    const parts = url.pathname.split('/').filter(Boolean);
    switch (platform) {
      case 'github':
        // https://gist.github.com/USER/GIST_ID
        if (url.hostname.includes('gist.github.com') && parts.length >= 2) {
          return { identity: parts[0], proof: parts[1] };
        }
        return { proof: parts.pop() || trimmed };
      case 'twitter':
        // https://twitter.com/USER/status/TWEET_ID or https://x.com/USER/status/TWEET_ID
        // x.com/i/status/TWEET_ID names no account
        if (parts.length >= 3 && parts[1] === 'status' && parts[0] !== 'i') {
          return { identity: parts[0], proof: parts[2] };
        }
        return { proof: parts.pop() || trimmed };
      case 'mastodon':
        // https://instance/@user/POST_ID
        if (parts.length >= 2 && parts[0].startsWith('@')) {
          return { identity: `${url.hostname}/${parts[0]}`, proof: parts[1] };
        }
        return { proof: parts.pop() || trimmed };
      case 'bluesky':
        // https://bsky.app/profile/USER/post/RKEY
        if (parts.length >= 4 && parts[0] === 'profile' && parts[2] === 'post') {
          return { identity: parts[1], proof: parts[3] };
        }
        return { proof: parts.pop() || trimmed };
      case 'telegram':
        // https://t.me/channel/123 → identity=channel, proof=channel/123.
        // Like a bare message path, a link's channel never replaces a saved account.
        if (parts.length >= 2) {
          return { identity: savedAccount || parts[0], proof: parts.join('/') };
        }
        if (parts.length === 1) {
          return { identity: savedAccount || parts[0], proof: parts[0] };
        }
        return { proof: url.pathname.slice(1) || trimmed };
      case 'discord':
        // The proof is the message link, whole. Popping the last segment made
        // identity and proof both the message id, so the username became a
        // snowflake the verifier's author check could never match.
        return { proof: trimmed };
      case 'youtube': {
        // https://www.youtube.com/@channel or /channel/UC... + proof from watch/shorts URLs
        const watchId = url.searchParams.get('v');
        if (watchId) {
          return { proof: watchId };
        }
        if (url.hostname.includes('youtu.be') && parts[0]) {
          return { proof: parts[0] };
        }
        if ((parts[0] === 'shorts' || parts[0] === 'live') && parts[1]) {
          return { proof: parts[1] };
        }
        // A channel link names the channel, in the form the verifier accepts
        // (@handle or channel id). /c/ and /user/ links name nothing it accepts.
        const channel = tidyYouTubeIdentity(trimmed);
        if (channel) {
          return { identity: channel, proof: trimmed };
        }
        return { proof: parts.pop() || trimmed };
      }
      case 'tiktok':
        // https://www.tiktok.com/@user/video/123...
        if (parts.length >= 3 && parts[0].startsWith('@') && parts[1] === 'video') {
          return { identity: parts[0].slice(1), proof: parts[2] };
        }
        if (parts[0]?.startsWith('@')) {
          return { identity: parts[0].slice(1), proof: trimmed };
        }
        return { proof: parts.pop() || trimmed };
      default:
        return { proof: trimmed };
    }
  } catch {
    // A Telegram message path names the channel or group it was posted in. That
    // is only a guess at the account, so it never replaces one already saved.
    const channel = platform === 'telegram' ? trimmed.match(/^(\w+)\/\d+$/)?.[1] : undefined;
    return { ...(channel ? { identity: savedAccount || channel } : {}), proof: trimmed };
  }
}

/**
 * The account a saved entry names. An entry whose account equals its proof was
 * saved by an older version of this page that put the proof in both slots, so it
 * names none and the page asks again. So does an account the verifier would
 * refuse, such as proof text saved in its place (#825).
 */
function savedAccountOf(entry: ExternalIdentity): string {
  if (entry.identity === entry.proof) return '';
  return isValidIdentity(entry.identity, entry.platform) ? entry.identity : '';
}

const PROOF_INSTRUCTIONS: Record<string, string> = {
  github: 'Create a public GitHub Gist containing the text below, then paste its link.',
  twitter: 'Post a tweet containing the text below, then paste its link.',
  mastodon: 'Post a toot containing the text below, then paste its link.',
  telegram: 'Send a message in a public channel/group containing the text below, then paste the message path (e.g. channelname/123).',
  bluesky: 'Post on Bluesky containing the text below, then paste its link.',
  discord: 'Post a message containing the text below, then right-click it and pick Copy Message Link. A server invite cannot prove who owns an account. Enter your Discord username — the one on your profile, not your display name.',
  youtube: "Create a public YouTube proof post (video/community/description containing the text below), then paste the proof URL. Enter your channel's @handle or channel ID.",
  tiktok: 'Create a TikTok post containing the text below, then paste the post URL.',
};

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  // The text on the clipboard, so "Copied!" never outlives the text it was about.
  const [copiedText, setCopiedText] = useState<string>();
  const copied = copiedText === text;

  const handleCopy = useCallback(async () => {
    const showCopied = () => {
      setCopiedText(text);
      setTimeout(() => setCopiedText((current) => (current === text ? undefined : current)), 2000);
    };
    try {
      await navigator.clipboard.writeText(text);
      showCopied();
    } catch {
      // Fallback for older browsers
      const textarea = document.createElement('textarea');
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      showCopied();
    }
  }, [text]);

  return (
    <Button variant="ghost" size="sm" onClick={handleCopy} className="h-7 gap-1 text-xs">
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? t('linkedAccountsSettings.copied') : t('linkedAccountsSettings.copy')}
    </Button>
  );
}

function VerificationBadge({ identity, pubkey }: { identity: ExternalIdentity; pubkey: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'idle' | 'checking' | 'verified' | 'failed'>('idle');
  const [error, setError] = useState<string>();

  const verify = useCallback(async () => {
    setStatus('checking');
    const result = await verifyIdentityClaim(identity, pubkey);
    if (result.verified) {
      setStatus('verified');
    } else {
      setStatus('failed');
      setError(result.error);
    }
  }, [identity, pubkey]);

  // Auto-verify when a proof is present or changes.
  useEffect(() => {
    if (identity.proof) {
      void verify();
    }
  }, [identity.proof, verify]);

  if (!identity.proof) {
    return (
      <Badge variant="outline" className="gap-1 text-yellow-600 border-yellow-300">
        <AlertTriangle className="h-3 w-3" />
        {t('linkedAccountsSettings.noProof')}
      </Badge>
    );
  }

  switch (status) {
    case 'idle':
      return (
        <Button variant="ghost" size="sm" onClick={verify} className="h-6 text-xs">
          {t('linkedAccountsSettings.verifyButton')}
        </Button>
      );
    case 'checking':
      return (
        <Badge variant="outline" className="gap-1">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t('linkedAccountsSettings.checking')}
        </Badge>
      );
    case 'verified':
      return (
        <Badge variant="outline" className="gap-1 text-green-600 border-green-300">
          <CheckCircle2 className="h-3 w-3" />
          {t('linkedAccountsSettings.verified')}
        </Badge>
      );
    case 'failed':
      return error === 'manual' ? (
        <a
          href={`${API_CONFIG.verificationService.baseUrl}/verify/${encodeURIComponent(identity.platform)}/${encodeURIComponent(identity.identity)}/${encodeURIComponent(identity.proof)}?pubkey=${pubkey}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ExternalLink className="h-3 w-3" />
          {t('linkedAccountsSettings.checkProof')}
        </a>
      ) : (
        <Badge variant="outline" className="gap-1 text-yellow-600 border-yellow-300" title={error}>
          <AlertTriangle className="h-3 w-3" />
          {t('linkedAccountsSettings.unverified')}
        </Badge>
      );
  }
}

function LinkedAccountItem({
  identity,
  pubkey,
  onRemove,
  onEdit,
  removing,
  disabled,
}: {
  identity: ExternalIdentity;
  pubkey: string;
  onRemove: () => void;
  onEdit: () => void;
  removing: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const config = SUPPORTED_PLATFORMS[identity.platform];
  const icon = PLATFORM_ICONS[identity.platform] ?? <Link2 className="h-5 w-5" />;

  return (
    <div className="flex items-center justify-between p-3 rounded-lg border">
      <div className="flex items-center gap-3">
        <div className="text-muted-foreground">{icon}</div>
        <div>
          <div className="flex items-center gap-2">
            <p className="font-medium">{identity.identity}</p>
            <Badge variant="secondary" className="text-xs">
              {config?.label ?? identity.platform}
            </Badge>
            <VerificationBadge identity={identity} pubkey={pubkey} />
          </div>
          <div className="flex gap-2 mt-1">
            {identity.profileUrl && (
              <a
                href={identity.profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-muted-foreground hover:underline flex items-center gap-1"
              >
                {t('linkedAccountsSettings.profileLink')} <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {identity.proofUrl && (
              <a
                href={identity.proofUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-muted-foreground hover:underline flex items-center gap-1"
              >
                {t('linkedAccountsSettings.proofLink')} <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1">
        {canonicalPlatform(identity.platform) !== 'instagram' && isValidVerifierPlatform(canonicalPlatform(identity.platform)) && (
          <Button variant="ghost" size="sm" onClick={onEdit} title={t('linkedAccountsSettings.editTooltip')}>
            <Pencil className="h-4 w-4" />
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onRemove} disabled={disabled} title={t('linkedAccountsSettings.removeTooltip')}>
          {removing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
}

export default function LinkedAccountsSettingsPage() {
  const { t } = useTranslation();
  const { user, metadata } = useCurrentUser();
  const { data: identities = [], isLoading } = useExternalIdentities(user?.pubkey);
  const addIdentity = useAddIdentity();
  const removeIdentity = useRemoveIdentity();
  // Each change replaces the whole list, so one started before another has
  // finished would undo it.
  const changing = addIdentity.isPending || removeIdentity.isPending;
  const { toast } = useToast();

  const [includeInvite, setIncludeInvite] = useState(true);
  const [platform, setPlatform] = useState('github');
  const [identity, setIdentity] = useState('');
  const [proof, setProof] = useState('');
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [editingIdentity, setEditingIdentity] = useState<ExternalIdentity | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const npub = user ? nip19.npubEncode(user.pubkey) : '';
  const selectedConfig = SUPPORTED_PLATFORMS[platform];
  // The name in a profile is only a claim, so link it once it resolves to this key.
  const { state: nip05State } = useNip05Validation(metadata?.nip05, user?.pubkey ?? '');
  // The check goes stale after five minutes. Keep its answer until the name is
  // refused, so the post does not change while the person is reading it.
  const nip05Claim = user && metadata?.nip05 ? `${user.pubkey}:${metadata.nip05}` : undefined;
  const [confirmedClaim, setConfirmedClaim] = useState<string>();
  useEffect(() => {
    if (nip05State === 'valid') setConfirmedClaim(nip05Claim);
    if (nip05State === 'invalid') setConfirmedClaim(undefined);
  }, [nip05State, nip05Claim]);
  const isNip05Confirmed = nip05State === 'valid' || confirmedClaim === nip05Claim;
  const divineInfo = metadata?.nip05 && isNip05Confirmed ? getDivineNip05Info(metadata.nip05) : null;
  const profileLink = divineInfo?.href || `https://divine.video/profile/${npub}`;
  const statement = buildProofStatement(npub);
  const verificationText = includeInvite
    ? `I'm on Divine, bringing back six-second loops made by real people.\n\n${profileLink}\n\n${statement}`
    : statement;
  const createProofUrl = selectedConfig?.createProofUrl?.(verificationText);

  const savedAccount = editingIdentity?.platform === platform ? savedAccountOf(editingIdentity) : '';

  const handleEdit = (id: ExternalIdentity) => {
    setEditingIdentity(id);
    setPlatform(id.platform);
    // For YouTube, show the channel in the spelling it will be saved in.
    const savedIdentity = savedAccountOf(id);
    setIdentity(id.platform === 'youtube' ? tidyYouTubeIdentity(savedIdentity) ?? '' : savedIdentity);
    // 'oauth' marks an account linked by signing in; it isn't a post to link to.
    setProof(id.proof === 'oauth' ? '' : id.proof);
    // Scroll to form
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
  };

  const handleCancelEdit = () => {
    setEditingIdentity(null);
    setPlatform('github');
    setIdentity('');
    setProof('');
  };

  const handleAdd = async () => {
    if (!proof.trim()) {
      toast({ title: t('linkedAccountsSettings.toastErrorTitle'), description: t('linkedAccountsSettings.toastEnterProof'), variant: 'destructive' });
      return;
    }

    try {
      const extracted = extractFromUrl(platform, proof, savedAccount);
      const cleanProof = extracted.proof;

      // Refuse anything that is not a message link — an invite, a DM link, a
      // channel link, a look-alike host — rather than publishing it as a proof
      // that can never verify.
      if (platform === 'discord' && !isDiscordMessageLink(cleanProof)) {
        toast({
          title: t('linkedAccountsSettings.toastErrorTitle'),
          description: t('linkedAccountsSettings.toastInvalidDiscordLink'),
          variant: 'destructive',
        });
        return;
      }

      // Use the account named by the link, or the typed or saved one. Never fall
      // back to the proof: it lands in the identity slot, where the verifier can
      // never match it.
      // A YouTube video link doesn't say which channel posted it either, so
      // the channel field is the only source (a pasted channel link already
      // filled it, and the person may have changed it since). It is tidied to
      // the one spelling the verifier accepts: an @handle or a channel id.
      const cleanIdentity = platform === 'youtube'
        ? tidyYouTubeIdentity(identity) ?? ''
        : tidyIdentity(platform, extracted.identity || identity);
      if (!cleanIdentity) {
        const description = platform === 'youtube'
          ? t('linkedAccountsSettings.toastInvalidYouTubeChannel')
          : t('linkedAccountsSettings.toastCannotDetermineUsername');
        toast({ title: t('linkedAccountsSettings.toastErrorTitle'), description, variant: 'destructive' });
        return;
      }
      // Refuse here what useAddIdentity would refuse, such as the post's text
      // pasted in place of its link: the hook's error would reach the person only
      // as a failed publish, which reads like a network problem.
      if (!validateExternalIdentityClaim({ platform, identity: cleanIdentity, proof: cleanProof }).valid) {
        toast({
          title: t('linkedAccountsSettings.toastErrorTitle'),
          description: t('linkedAccountsSettings.toastProofRejected'),
          variant: 'destructive',
        });
        return;
      }
      // An update can change the identity (an older YouTube entry is saved
      // under its channel now), so name the edited row for the hook to drop.
      const { signIn } = await addIdentity.mutateAsync({
        platform,
        identity: cleanIdentity,
        proof: cleanProof,
        replaces: editingIdentity
          ? { platform: editingIdentity.platform, identity: editingIdentity.identity }
          : undefined,
      });
      const isEditing = !!editingIdentity;
      const platformLabel = selectedConfig?.label ?? platform;

      // Auto-verify the newly linked identity
      const newIdentity: ExternalIdentity = {
        platform,
        identity: cleanIdentity,
        proof: cleanProof,
        profileUrl: selectedConfig?.profileUrl(cleanIdentity) ?? '',
        proofUrl: selectedConfig?.proofUrl(cleanIdentity, cleanProof) ?? '',
      };
      const verifyResult = await verifyIdentityClaim(newIdentity, user!.pubkey);
      if (signIn && !signIn.revoked) {
        // The update replaced another account and the verifier kept its
        // sign-in record. Only one toast shows at a time, so this one wins:
        // the new account's check still shows on its row.
        toast({
          title: t('linkedAccountsSettings.toastUpdatedTitle'),
          description: t('linkedAccountsSettings.toastSignInNotCleared'),
        });
      } else if (verifyResult.verified) {
        toast({
          title: t('linkedAccountsSettings.toastVerifiedTitle'),
          description: isEditing
            ? t('linkedAccountsSettings.toastUpdatedAndVerified', { platform: platformLabel })
            : t('linkedAccountsSettings.toastLinkedAndVerified', { platform: platformLabel }),
        });
      } else {
        toast({
          title: isEditing ? t('linkedAccountsSettings.toastUpdatedTitle') : t('linkedAccountsSettings.toastLinkedTitle'),
          description: isEditing
            ? t('linkedAccountsSettings.toastUpdatedCheckProof', { platform: platformLabel })
            : t('linkedAccountsSettings.toastLinkedCheckProof', { platform: platformLabel }),
        });
      }

      setIdentity('');
      setProof('');
      setEditingIdentity(null);
    } catch {
      toast({ title: t('linkedAccountsSettings.toastErrorTitle'), description: t('linkedAccountsSettings.toastFailedPublish'), variant: 'destructive' });
    }
  };

  const handleRemove = async (id: ExternalIdentity) => {
    const key = `${id.platform}:${id.identity}`;
    setRemovingKey(key);
    try {
      const { signIn } = await removeIdentity.mutateAsync({ platform: id.platform, identity: id.identity });
      // The row is gone either way, so this is a plain toast, not a destructive one.
      // It only adds that the verifier's sign-in record is still there.
      toast({
        title: t('linkedAccountsSettings.toastRemovedTitle'),
        description: signIn && !signIn.revoked
          ? t('linkedAccountsSettings.toastSignInNotCleared')
          : t('linkedAccountsSettings.toastAccountUnlinked'),
      });
    } catch {
      toast({ title: t('linkedAccountsSettings.toastErrorTitle'), description: t('linkedAccountsSettings.toastFailedRemove'), variant: 'destructive' });
    } finally {
      setRemovingKey(null);
    }
  };

  if (!user) {
    return (
      <div className="container max-w-4xl mx-auto px-4 py-8">
        <Card>
          <CardContent className="py-12 text-center">
            <Shield className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
            <p className="text-lg font-medium mb-2">{t('linkedAccountsSettings.authRequiredTitle')}</p>
            <p className="text-muted-foreground">{t('linkedAccountsSettings.authRequiredDescription')}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container max-w-4xl mx-auto px-4 py-8">
      <div className="mb-8">
        <Link
          to={`/profile/${nip19.npubEncode(user.pubkey)}`}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-4"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('linkedAccountsSettings.backToProfile')}
        </Link>
        <h1 className="text-3xl font-bold flex items-center gap-2 mb-2">
          <Link2 className="h-8 w-8" />
          {t('linkedAccountsSettings.heading')}
        </h1>
        <p className="text-muted-foreground">
          {t('linkedAccountsSettings.choices')}
        </p>
      </div>

      <Card className="mb-6 overflow-hidden">
        <CardContent className="divide-y p-0">
          {([
            ['crosspost', ShareNetwork, 'https://crossposter.divine.video/'],
            ['confirm', Shield, 'https://verifier.divine.video/'],
            ['login', Key, `${DIVINE_LOGIN_ORIGIN}/settings/security`],
          ] as const).map(([action, Icon, url]) => (
            <a
              key={action} href={url} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-4 px-5 py-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
            >
              <Icon className="h-6 w-6 shrink-0 text-primary" aria-hidden />
              <div className="flex-1">
                <div className="font-semibold">{t(`linkedAccountsSettings.${action}Title`)}</div>
                <p className="text-sm text-muted-foreground">{t(`linkedAccountsSettings.${action}Detail`)}</p>
              </div>
              <ExternalLink className="h-4 w-4 shrink-0" aria-hidden />
            </a>
          ))}
        </CardContent>
      </Card>

      {/* Current Linked Accounts */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5" />
            {t('linkedAccountsSettings.yourLinkedAccountsTitle', { count: identities.length })}
          </CardTitle>
          <CardDescription>
            {t('linkedAccountsSettings.yourLinkedAccountsDescription')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2">
              {[...Array(2)].map((_, i) => (
                <Skeleton key={i} className="h-16 w-full" />
              ))}
            </div>
          ) : identities.length > 0 ? (
            <div className="space-y-2">
              {identities.map((id) => (
                <LinkedAccountItem
                  key={`${id.platform}:${id.identity}`}
                  identity={id}
                  pubkey={user.pubkey}
                  onRemove={() => handleRemove(id)}
                  onEdit={() => handleEdit(id)}
                  removing={removingKey === `${id.platform}:${id.identity}`}
                  disabled={changing}
                />
              ))}
            </div>
          ) : (
            <p className="text-center text-muted-foreground py-8">
              {t('linkedAccountsSettings.noAccountsLinked')}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Add / Edit Account */}
      <Card ref={formRef}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {editingIdentity ? <Pencil className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
            {editingIdentity ? t('linkedAccountsSettings.editLinkedAccountTitle') : t('linkedAccountsSettings.linkNewAccountTitle')}
          </CardTitle>
          <CardDescription>
            {editingIdentity ? t('linkedAccountsSettings.editLinkedAccountDescription') : t('linkedAccountsSettings.linkNewAccountDescription')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Step 1: Select platform */}
          <div className="space-y-3">
            <Label>{t('linkedAccountsSettings.platformLabel')}</Label>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {Object.entries(SUPPORTED_PLATFORMS).filter(([key]) => key !== 'instagram').map(([key, config]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => { if (!editingIdentity) { setPlatform(key); setIdentity(''); setProof(''); } }}
                  disabled={!!editingIdentity}
                  className={`flex flex-col items-center gap-1.5 p-3 rounded-lg border-2 transition-colors ${
                    platform === key
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-muted hover:border-primary/50 hover:bg-muted/50 text-muted-foreground'
                  } ${editingIdentity ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <div className="h-8 w-8 flex items-center justify-center [&>svg]:h-8 [&>svg]:w-8">
                    {PLATFORM_ICONS[key]}
                  </div>
                  <span className="text-xs font-medium">{config.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Instructions */}
          <Card className="border-blue-500/50 bg-blue-50 dark:bg-blue-950/20">
            <CardContent className="py-4">
              <p className="text-sm font-medium mb-2">{t('linkedAccountsSettings.step1Title')}</p>
              <p className="text-sm text-muted-foreground mb-3">
                {t(`linkedAccountsSettings.proofInstructions.${platform}`, { defaultValue: PROOF_INSTRUCTIONS[platform] })}
              </p>
              <label className="mb-3 flex items-center gap-2 text-sm">
                <Checkbox
                  checked={includeInvite}
                  onCheckedChange={(checked) => setIncludeInvite(checked === true)}
                />
                {t('linkedAccountsSettings.includeInvite')}
              </label>
              <div className="relative">
                {/* The post is English in every locale, so Arabic and Urdu pages must not reorder it */}
                <code dir="ltr" className="block p-3 pr-20 bg-muted rounded text-xs break-all whitespace-pre-wrap">
                  {verificationText}
                </code>
                <div className="absolute top-1 right-1">
                  <CopyButton text={verificationText} />
                </div>
              </div>

              {createProofUrl && (
                <div className="mt-3">
                  <a
                    href={createProofUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm text-blue-600 dark:text-blue-400 hover:underline font-medium"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {platform === 'github' && t('linkedAccountsSettings.createGist')}
                    {platform === 'twitter' && t('linkedAccountsSettings.postOnTwitter')}
                    {platform === 'bluesky' && t('linkedAccountsSettings.postOnBluesky')}
                  </a>
                </div>
              )}
            </CardContent>
          </Card>

          {/* The handle, where the proof link cannot carry it */}
          {platform === 'youtube' && (
            <div className="space-y-2">
              <Label className="text-sm font-medium">
                {t('linkedAccountsSettings.youtubeChannelLabel')}
              </Label>
              <Input
                placeholder={t('linkedAccountsSettings.youtubeChannelPlaceholder')}
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
              />
            </div>
          )}
          {platform === 'discord' && (
            <div className="space-y-2">
              <Label className="text-sm font-medium">
                {t('linkedAccountsSettings.discordUsernameLabel')}
              </Label>
              <Input
                placeholder={t('linkedAccountsSettings.discordUsernamePlaceholder')}
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
              />
            </div>
          )}

          {/* Step 2: Paste proof link */}
          <div className="space-y-2">
            <Label className="text-sm font-medium">{t('linkedAccountsSettings.step2Title')}</Label>
            <Input
              placeholder={PROOF_PLACEHOLDERS[platform] ?? t('linkedAccountsSettings.pasteFullUrl')}
              value={proof}
              onChange={(e) => {
                const val = e.target.value;
                setProof(val);
                // Auto-extract identity from URL
                const extracted = extractFromUrl(platform, val, savedAccount);
                if (extracted.identity) {
                  setIdentity(extracted.identity);
                }
              }}
            />
            {identity && platform !== 'discord' && platform !== 'youtube' && (
              <p className="text-xs text-green-600">
                {t('linkedAccountsSettings.detectedLabel')} <span className="font-medium">{identity}</span>
              </p>
            )}
          </div>

          <div className="flex gap-2">
            {editingIdentity && (
              <Button variant="outline" onClick={handleCancelEdit} className="flex-shrink-0">
                <X className="h-4 w-4 mr-2" />
                {t('linkedAccountsSettings.cancelButton')}
              </Button>
            )}
            <Button
              onClick={handleAdd}
              disabled={
                !proof.trim()
                || ((platform === 'discord' || platform === 'youtube') && !identity.trim())
                || changing
              }
              className="w-full"
            >
              {addIdentity.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  {t('linkedAccountsSettings.publishing')}
                </>
              ) : editingIdentity ? (
                <>
                  <Check className="h-4 w-4 mr-2" />
                  {t('linkedAccountsSettings.updateAccountButton')}
                </>
              ) : (
                <>
                  <Plus className="h-4 w-4 mr-2" />
                  {t('linkedAccountsSettings.linkAccountButton')}
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
