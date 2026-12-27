// ABOUTME: Privacy Policy page for Divine
// ABOUTME: Explains data collection, use, disclosure, and user rights

import { useTranslation } from 'react-i18next';
import { ZendeskWidget } from '@/components/ZendeskWidget';
import { MarketingLayout } from '@/components/MarketingLayout';

export function PrivacyPage() {
  const { t } = useTranslation();
  return (
    <MarketingLayout>
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <ZendeskWidget />
        <h1 className="text-4xl font-extrabold mb-4">{t('privacyPage.title')}</h1>
        <p className="text-muted-foreground mb-8">{t('privacyPage.lastUpdated', { date: 'December 27, 2026' })}</p>

        <div className="space-y-8 text-muted-foreground leading-relaxed">
          {/* 1. Overview */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">1. Overview</h2>
            <p className="mb-3">
              This Privacy Policy explains how Verse Communications PBC dba Divine (&ldquo;Divine,&rdquo;
              &ldquo;we,&rdquo; &ldquo;us,&rdquo; or &ldquo;our&rdquo;) collects, uses, and discloses
              information in connection with the Divine&trade; app (the &ldquo;Service&rdquo;).
            </p>
            <p className="mb-3">
              The Service also includes Divine Identity Verification, the account verification service at
              verifier.divine.video, which Divine operates. This Privacy Policy covers it.
            </p>
            <p className="mb-3">
              Divine operates as an interface to the decentralized Nostr protocol. As a result, information you
              publish through the Service may be distributed across independent relays and systems that Divine
              does not own or control. This Privacy Policy applies only to information processed through
              Divine-controlled infrastructure.
            </p>
            <p>
              For purposes of applicable data protection law, Verse Communications PBC acts as the data
              controller for information processed through Divine-controlled infrastructure, except where
              otherwise specified.
            </p>
          </section>

          {/* 2. Definitions */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">2. Definitions</h2>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Divine-controlled infrastructure&rdquo;</strong> means
              websites, apps, relays, media storage, APIs, and other systems owned or controlled by Divine.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Linked account&rdquo;</strong> means an account you
              hold on another service, such as Bluesky, GitHub, Mastodon, Telegram, Discord, X, or TikTok, that
              you choose to connect to your Nostr public key through Divine Identity Verification.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Externally hosted content&rdquo;</strong> means any
              video, image, audio file, or other media referenced within a Nostr event that is stored on
              third-party infrastructure.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Nostr&rdquo;</strong> means the decentralized protocol
              known as &ldquo;Notes and Other Stuff Transmitted by Relays,&rdquo; which enables users to publish,
              retrieve, and verify content using cryptographic keypairs and signed messages.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Nostr event&rdquo;</strong> means a cryptographically
              signed data object published using the Nostr protocol. A Nostr event may include a public key,
              timestamp, event kind, content, tags, metadata, and a digital signature. Once broadcast, Nostr
              events may be stored or replicated across multiple independent relays, including relays Divine does
              not own or control.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Nostr keypair&rdquo;</strong> means the cryptographic
              public/private keypair used to create, sign, and authenticate Nostr events. The public key functions
              as a user identifier across the Nostr protocol, and the private key is required to sign events and
              prove authorship.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Proof post&rdquo;</strong> means a public post, video,
              gist, or message you publish on another service that contains your Nostr public key, so that Divine
              Identity Verification can check that you control that account.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Relay&rdquo;</strong> means any independently operated
              server implementing the Nostr protocol for receiving, storing, indexing, or redistributing Nostr
              events. Unless expressly stated otherwise, relays are not operated by Divine.
            </p>
            <p>
              <strong className="text-foreground">&ldquo;User content&rdquo;</strong> means any Nostr event,
              media, metadata, username, profile information, or other material submitted, published, uploaded,
              linked, or otherwise made available by a user through the Service, whether hosted by Divine or
              externally.
            </p>
          </section>

          {/* 3. Non-Custodial and Custodial Use */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              3. Non-Custodial and Custodial Use
            </h2>
            <p className="mb-3">
              Divine primarily operates as a non-custodial interface for interacting with Nostr events.
            </p>
            <p className="mb-3">
              If you use a self-custodied Nostr keypair, Divine does not store your private key and does not
              maintain a traditional account on your behalf. Your interactions with the Service are associated
              with your public key and the Nostr events you publish or retrieve.
            </p>
            <p>
              Divine may offer optional features, such as Divine Login, that involve server-side encryption,
              storage, backup, recovery, or management of signing material. If you use those features, Divine may
              process and store encrypted key material and related account data necessary to authenticate you and
              carry out actions you authorize. Additional disclosures or terms may apply to those features.
            </p>
          </section>

          {/* 4. Information We Collect */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">4. Information We Collect</h2>
            <p className="mb-3">
              Divine may collect and process information in several categories. The categories of personal
              information collected may include identifiers (such as public keys or IP addresses), internet or
              network activity information, and user-generated content.
            </p>
            <p className="mb-3">
              We collect information you provide directly, including Nostr events, profile metadata,
              communications with Divine, and reports submitted through the Service.
            </p>
            <p className="mb-3">
              We collect information automatically when you use the Service, including device and browser
              information, IP address, approximate location derived from network signals, and logs relating to
              interactions with Divine-controlled infrastructure.
            </p>
            <p className="mb-3">
              Divine uses Shorebird to check for and deliver app updates. When the app checks for an update,
              Shorebird receives a random identifier unique to that app installation, the app, release, and patch
              versions, update channel, platform, device architecture, and patch download or installation status.
              This information is used to deliver updates, diagnose update failures, and produce aggregated update
              and active-install analytics. The installation identifier is not an advertising identifier and is
              not used for advertising or cross-app tracking.
            </p>
            <p className="mb-3">
              When you're signed in, the app tells Divine when you open and close it, and checks in once a
              minute while it's open. We use this only to time notifications. Whether the app is open right
              now is kept for three minutes. Each app session's latest check-in, including when it happened,
              its last reported open or closed state, and visit and sequence numbers, is kept for seven days.
              Visit-related notification state for your account is kept until 90 days after its last accepted
              check-in. It isn't shown to anyone.
            </p>
            <p className="mb-3">
              The notification activity disclosure in Section 4 is effective November 5, 2026.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">Usage analytics in the app.</strong> The Divine app uses Google
              Firebase Analytics and Firebase Performance Monitoring to understand how the app is used and how
              well it works, for example which screens people open, how long feeds take to load, how often
              publishing succeeds, and whether notifications are opened. When you are signed in, Firebase Analytics
              events are linked to your Nostr public key, and Divine may combine them with other information it holds, for
              example to understand which campaigns bring people to Divine. The app does not collect your
              device&rsquo;s advertising identifier. Some devices also send Divine anonymous measurements of how
              well videos play.
            </p>
            <p className="mb-3">
              Usage analytics are on unless you turn them off. In the app, go to Settings, then Privacy &amp;
              safety, and turn off &ldquo;Share usage data&rdquo;. Turning it off stops Firebase Analytics and
              Performance Monitoring, stops the video playback measurements and the view events described below,
              deletes analytics data waiting to be sent from your device, and resets the app&rsquo;s analytics
              identifier.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">Crash and error reports.</strong> The Divine app uses Firebase
              Crashlytics, and divine.video uses Sentry, to receive reports when something goes wrong, such as
              crashes, errors, and failed requests. Reports can include diagnostic details such as error messages
              and the steps leading up to a problem. When you are signed in, they can be linked to your Nostr
              public key, so Divine can investigate problems on your account. divine.video also sends Sentry timing
              measurements for a sample of page loads. These are sent without your public key, but they share a
              random identifier with any error report from the same page load, so the two can be matched.
              Separately, divine.video sends Sentry a short record of each page view, with the time and your
              browser. It can include your public key when you are signed in. Crash and error reporting is not
              affected by the &ldquo;Share usage data&rdquo; setting.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">View history.</strong> When you watch videos while signed in,
              the Divine app and divine.video publish view events: Nostr events signed with your key that record
              which video you watched, for how long, how you found it, and, in the app, how many times it looped.
              Both the app and divine.video send these events to Divine&rsquo;s relay and to other relays they are
              connected to, which handle them under their own rules. Divine uses them to count views and to
              improve recommendations, and keeps each account&rsquo;s viewing history with no set end date, until
              the account is deleted. In the app, turning off &ldquo;Share usage data&rdquo; stops these events.
              divine.video does not offer this setting. When you are signed in, divine.video sends view events for
              eligible playback.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">Watched videos in your browser.</strong> Separately,
              divine.video keeps a list in your browser of videos you have mostly watched so the unwatched
              filter can hide them in Discover. The browser keeps a separate list for each account and for
              signed-out viewing, with up to 10,000 recent entries per list. The lists stay in this browser after
              you sign out. Clearing the site&rsquo;s data removes them.
            </p>
            <p className="mb-3">
              <strong className="text-foreground">Push notifications.</strong> If you allow notifications, the
              app gives Divine&rsquo;s push service a device token from Firebase Cloud Messaging, together with
              your time zone, the kinds of notifications you have chosen to receive, and basic app and install
              details, in encrypted Nostr events sent to Divine&rsquo;s relay. Divine uses this to deliver
              notifications. A device registration expires after 90 days unless the app renews it.
            </p>
            <p className="mb-3">
              If you link an account from another service, Divine collects limited information about that
              account, such as its username and the service&rsquo;s identifier for it. If you become a Divine
              Supporter, Divine receives information about your purchase from Apple or Google, but never your
              payment card details. Sections 6 and 7 explain what Divine collects, how long it is kept, and how to
              remove it.
            </p>
            <p className="mb-3">
              We may also collect and generate information for safety and moderation purposes, including reports,
              enforcement actions, and identifiers or hashes used to detect abuse, fraud, or prohibited content.
            </p>
            <p>
              Providing certain information may be necessary to use specific features of the Service. If you
              choose not to provide such information, some features may not function as intended.
            </p>
          </section>

          {/* 5. Public, Divine-Controlled, and Third-Party Data */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              5. Public, Divine-Controlled, and Third-Party Data
            </h2>
            <p className="mb-3">
              Because the Service operates on Nostr, it is important to distinguish between different categories
              of data.
            </p>
            <p className="mb-3">
              Nostr events are generally public and may be stored, replicated, indexed, or displayed by
              independent relays and clients. Once published, such data may remain available outside
              Divine-controlled infrastructure.
            </p>
            <p className="mb-3">
              Divine-controlled data includes information processed or stored on systems owned or operated by
              Divine, such as logs, moderation records, and account-related data associated with optional features
              like Divine Login.
            </p>
            <p>
              The Service may also display or link to externally hosted content stored on third-party servers,
              relays, archives, or storage providers. Divine does not own or control those systems and is not
              responsible for their handling of data.
            </p>
          </section>

          {/* 6. Linked Accounts and Divine Identity Verification */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              6. Linked Accounts and Divine Identity Verification
            </h2>
            <h3 className="text-lg font-bold text-foreground mb-2">6.1 What it does</h3>
            <p className="mb-3">
              Divine Identity Verification lets you show that an account you hold on another service belongs to
              you. The Divine app and divine.video use it too. You can link an account in two ways: by publishing
              a proof post, or, for some services, by signing in to that service. Linking is optional. You choose
              which accounts to link, and you can unlink them at any time.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.2 Linking with a proof post</h3>
            <p className="mb-3">
              When you ask Divine to check a proof post, Divine&rsquo;s servers fetch that post from the other
              service and check that it contains your Nostr public key and was published by the account you
              named. Divine reads only what the service makes available for that post:
            </p>
            <ul className="list-disc pl-6 space-y-2 mb-3">
              <li>GitHub: the public gist you name.</li>
              <li>X (Twitter): the public post you name, through X&rsquo;s public embed service.</li>
              <li>
                Mastodon: the public post you name, from your Mastodon server, and, if needed, a public lookup of
                your account on that server.
              </li>
              <li>Telegram: the public post you name, from Telegram&rsquo;s public web preview.</li>
              <li>
                Bluesky: the public post you name, through Bluesky&rsquo;s public service. Divine can also read a
                public Divine link record stored in your Bluesky account, if you created one.
              </li>
              <li>
                Discord: the message you name, read by Divine&rsquo;s Discord bot. The bot can only read messages
                in channels it has access to, such as the verification channel in Divine&rsquo;s Discord server.
              </li>
              <li>TikTok: the public video you name, through TikTok&rsquo;s public embed service.</li>
            </ul>
            <p className="mb-3">
              Divine does not keep the content of your proof post. Divine keeps the result of a check (whether it
              passed, and why not if it failed) for up to 24 hours, so repeated checks don&rsquo;t reach the other
              service each time. A failed check is kept for up to 15 minutes. If you delete a proof post, Divine
              may still report the link as confirmed for up to 24 hours.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.3 Linking by signing in</h3>
            <p className="mb-3">
              For some services you can link an account by signing in to that service instead of posting. You
              sign in on the other service&rsquo;s own page, not on Divine&rsquo;s, and that service asks you to
              agree to what Divine is asking for. Divine asks only for the access it needs to learn which account
              you signed in with:
            </p>
            <ul className="list-disc pl-6 space-y-2 mb-3">
              <li>
                <strong className="text-foreground">Bluesky.</strong> Divine signs you in through your Bluesky
                provider using the AT Protocol&rsquo;s standard sign-in. Divine learns your account&rsquo;s
                permanent identifier (its DID) and checks your public account records to confirm your handle.
              </li>
            </ul>
            <p className="mb-3">
              After you sign in, you confirm the link from your Divine account by signing your updated list of
              linked accounts. A sign-in you don&rsquo;t confirm within 10 minutes is discarded.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.4 What Divine keeps, and for how long</h3>
            <p className="mb-3">
              When you confirm a sign-in link, Divine keeps a link record on Divine-controlled infrastructure. The
              record contains:
            </p>
            <ul className="list-disc pl-6 space-y-2 mb-3">
              <li>the service and your username or handle on it;</li>
              <li>the account&rsquo;s permanent identifier on the service, such as your Bluesky DID;</li>
              <li>your Nostr public key;</li>
              <li>
                when you linked the account, and the identifier and time of the Nostr event you signed to confirm
                it.
              </li>
            </ul>
            <p className="mb-3">
              A Bluesky link you confirm now is kept until you unlink the account. Older Bluesky links, and links
              made by signing in to other services, last 30 days from when you linked the account. After that they
              expire, and the link no longer shows as confirmed until you sign in again. Unlinking an account
              also asks for its link record to be deleted. Section 6.7 explains what happens if that fails.
            </p>
            <p className="mb-3">
              To keep a Bluesky link accurate, Divine asks your Bluesky host, using your account&rsquo;s public
              identifier (DID), whether your account is still active, and remembers the answer for up to an hour.
              If your Bluesky account is deleted or deactivated, the link stops showing as confirmed, but Divine
              keeps the record until you unlink it, so the link counts again if your account comes back.
            </p>
            <p className="mb-3">
              To make checks faster, Divine also briefly remembers public lookups, such as which Bluesky account a
              handle points to (up to 1 hour).
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.5 Access tokens</h3>
            <p className="mb-3">
              When you sign in with Bluesky, your Bluesky provider sends Divine an access token along with your
              account&rsquo;s permanent identifier (DID). Divine reads the DID, checks your public account records,
              and discards the token without using it or storing it. Divine asks only for Bluesky&rsquo;s basic
              sign-in permission, so it cannot post for you, read your messages, or access your account.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.6 Linked accounts are public</h3>
            <p className="mb-3">
              A linked account is meant to be seen. When you link an account, the Divine app, divine.video, or
              Divine Identity Verification publishes it as part of your public Nostr profile, in a list of your
              linked accounts (a Nostr &ldquo;identity&rdquo; list, as described in Nostr&rsquo;s NIP-39). This
              list is a Nostr event signed with your key. It is sent to Divine&rsquo;s relay and to independent
              relays that Divine does not control, and anyone can read it.
            </p>
            <p className="mb-3">
              Anyone can also ask Divine Identity Verification whether the accounts on a person&rsquo;s public list
              check out, or which Nostr accounts list a given account on another service. Divine answers only
              from what people have published on their own lists and from its current checks.
            </p>
            <p className="mb-3">
              When you unlink an account, Divine publishes an updated list without it. Relays that follow
              Nostr&rsquo;s rules replace the old list with the new one. But, as Section 17 explains, copies of
              the old list may remain on relays, archives, or other systems that Divine does not control, and
              Divine cannot delete them.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.7 Unlinking and revoking access</h3>
            <p className="mb-3">
              You can unlink an account at any time in the Divine app, on divine.video, or at
              verifier.divine.video. This takes two steps: it removes the account from your public list of linked
              accounts, then asks Divine Identity Verification to delete the link record, if there is one.
            </p>
            <p className="mb-3">
              The second step can fail, for example if the connection drops. The account is then off your public
              list, but Divine may still hold the link record, and can still confirm the link to anyone who asks
              about that account together with your public key. For a Bluesky link you confirm now, a record left
              behind stays until it is deleted. Other link records expire as described in Section 6.4.
              divine.video and verifier.divine.video show a message when the second step fails; the Divine app
              does not. If you see that message, or want to be sure, you can ask Divine to delete the record as
              described in Section 13.
            </p>
            <p className="mb-3">
              Because Divine doesn&rsquo;t keep access tokens, Divine has no ongoing access to your account on the
              other service to revoke. If that service lists Divine among your connected apps, you can remove it
              there, but that does not unlink the account on Divine, because the service does not tell Divine. To
              remove the link, unlink it on Divine.
            </p>
            <p className="mb-3">
              Deleting your Divine account does not remove link records. Unlink your accounts first, or ask Divine
              to delete them as described in Section 13.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">6.8 Preventing abuse</h3>
            <p>
              To protect Divine Identity Verification from abuse, Divine counts requests by IP address and by
              Nostr public key over one-minute windows. These counters are deleted after about two minutes.
            </p>
          </section>

          {/* 7. Purchases and Supporter Membership */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              7. Purchases and Supporter Membership
            </h2>
            <h3 className="text-lg font-bold text-foreground mb-2">7.1 How purchases work</h3>
            <p className="mb-3">
              You can become a Divine Supporter through an in-app purchase in the Divine app. Apple (the App
              Store) or Google (Google Play) processes the payment under its own terms and privacy policy. Divine
              never receives your payment card number, billing address, or the details of your Apple or Google
              account, and the app does not give the store your Nostr public key.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">7.2 What Divine receives and keeps</h3>
            <p className="mb-3">
              When you buy or restore a membership, the app sends Divine proof of the purchase from the store.
              Divine checks it with Apple or Google and keeps a purchase record that contains:
            </p>
            <ul className="list-disc pl-6 space-y-2 mb-3">
              <li>the store and the membership plan you bought;</li>
              <li>the store&rsquo;s identifier for the purchase (a transaction identifier or purchase token);</li>
              <li>your Nostr public key;</li>
              <li>
                the membership&rsquo;s status and dates, such as when it started, when it is paid through, any grace
                period, and whether it renews;
              </li>
              <li>whether the purchase was made in the store&rsquo;s test environment;</li>
              <li>records of each attempt to register a purchase, and whether it succeeded;</li>
              <li>
                your recognition settings and when you chose them, the dates you first and last supported, and a
                history of changes to your Supporter status and recognition settings, which Divine&rsquo;s own
                services use.
              </li>
            </ul>
            <p className="mb-3">
              Divine keeps the store&rsquo;s identifier so it can check your membership with Apple or Google again.
              Divine re-checks memberships regularly, and when the store tells Divine that something changed, such
              as a renewal, a refund, or a cancellation. These checks send the store only its own identifier for
              the purchase, never your Nostr public key.
            </p>
            <p className="mb-3">
              When you are signed in, the Divine app asks Divine for your Supporter status when you open Settings,
              your profile, or the Supporter screen. divine.video asks automatically on most pages if you signed in
              with a Divine account or by entering your private key. If you signed in with an external signer, such
              as a browser extension, divine.video asks only when you choose to check. The first time the app or
              divine.video asks, Divine creates a Supporter record for your public key, with public recognition
              turned off, even if you never buy anything.
            </p>
            <p className="mb-3">
              Purchases made through Apple&rsquo;s or Google&rsquo;s testing programs, such as TestFlight, are
              recorded the same way and can also grant Supporter status.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">7.3 Who can see that you are a Supporter</h3>
            <p className="mb-3">
              Your Supporter status is private by default. If you turn on the setting to show your Supporter
              badge publicly, anyone can ask Divine whether your public key is a current Supporter, and Divine apps
              may show a badge on your profile. Divine answers yes only for Supporters who turned this on and whose
              membership is current. You can turn it off at any time.
            </p>
            <p className="mb-3">
              Divine&rsquo;s own services may use your Supporter status and the dates of your support to provide
              Supporter benefits, whether or not your badge is public.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">7.4 On your device</h3>
            <p className="mb-3">
              The app keeps a copy of your Supporter status on your device, so it can show it without asking
              Divine each time.
            </p>

            <h3 className="text-lg font-bold text-foreground mb-2">7.5 Cancelling, and how long records are kept</h3>
            <p className="mb-3">
              Divine does not cancel memberships. To stop paying, cancel the subscription in your Apple or Google
              account settings. Deleting your Divine account does not cancel a store subscription.
            </p>
            <p>
              Purchase records and Supporter records do not expire automatically, and deleting your Divine account
              does not remove them. Divine keeps them for as long as needed to provide Supporter benefits, handle
              refunds and disputes, prevent fraud, and meet legal and accounting obligations. You can ask Divine to
              delete them as described in Section 13. Some records may need to be kept where the law requires it.
            </p>
          </section>

          {/* 8. How We Use Information */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">8. How We Use Information</h2>
            <p className="mb-3">
              Divine processes information as reasonably necessary to operate, secure, maintain, and improve the
              Service.
            </p>
            <p className="mb-3">
              This includes rendering and transmitting Nostr events, authenticating users, verifying accounts you
              choose to link from other services, processing Supporter purchases and providing Supporter benefits,
              caching or indexing content, enforcing Safety Standards, detecting and preventing abuse or illegal activity, responding
              to user inquiries, and complying with applicable law.
            </p>
            <p>
              Divine may also use information to maintain the reliability, performance, and security of the
              Service, including through logging, monitoring, and troubleshooting activities.
            </p>
          </section>

          {/* 9. Legal Bases for Processing */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              9. Legal Bases for Processing
            </h2>
            <p className="mb-3">
              Where applicable under data protection law, Divine processes personal data on the following legal
              bases:
            </p>
            <ul className="list-disc pl-6 space-y-2 mb-3">
              <li>
                To operate and provide the Service, including rendering and transmitting Nostr events: legitimate
                interests
              </li>
              <li>
                To authenticate users and enable account-related functionality, including Divine Login: contractual
                necessity and legitimate interests
              </li>
              <li>
                To verify and display accounts you choose to link through Divine Identity Verification: consent and
                legitimate interests
              </li>
              <li>
                To process Supporter purchases and provide Supporter benefits: contractual necessity
              </li>
              <li>
                To keep Supporter settings and status records for signed-in accounts that have not bought a
                membership: legitimate interests
              </li>
              <li>
                To understand and improve how the Service is used, including usage analytics and view history:
                legitimate interests
              </li>
              <li>
                To find and fix crashes and errors: legitimate interests
              </li>
              <li>
                To enforce Safety Standards, prevent abuse, and maintain security: legitimate interests and legal
                obligations
              </li>
              <li>
                To comply with applicable law, including responding to lawful requests: legal obligations
              </li>
              <li>
                Where required, based on user consent: consent
              </li>
            </ul>
            <p>
              Where Divine relies on legitimate interests, it does so after considering the potential impact on
              users and their rights.
            </p>
          </section>

          {/* 10. Disclosure of Information */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">10. Disclosure of Information</h2>
            <p className="mb-3">
              Divine may disclose information to service providers that process data on our behalf and under our
              instructions to support the operation of Divine-controlled infrastructure, to comply with legal
              obligations or lawful requests, to protect the rights, safety, and integrity of the Service and its
              users, or as otherwise permitted by law. These service providers include, for example, Google, which
              provides Firebase Analytics, Performance Monitoring, Crashlytics, and Cloud Messaging for the app;
              Sentry, which provides error and performance reporting for divine.video; and Cloudflare, which hosts
              Divine Identity Verification and the service that keeps Supporter purchase records.
            </p>
            <p className="mb-3">
              When you link an account, the other service learns that you are signing in to Divine, or that Divine
              is checking one of your public posts, as described in Section 6. When you make a purchase, Apple or
              Google receives Divine&rsquo;s requests to check it, which carry only the store&rsquo;s own identifier
              for the purchase, as described in Section 7. Each service handles that information under its own
              privacy policy.
            </p>
            <p>
              Because the Service interacts with decentralized systems, information contained in Nostr events may
              be accessible to independent relays, clients, and third-party systems outside Divine&rsquo;s
              control.
            </p>
          </section>

          {/* 11. International Data Transfers */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              11. International Data Transfers
            </h2>
            <p className="mb-3">
              Divine operates globally, and information may be processed in jurisdictions outside your country of
              residence, including the United States.
            </p>
            <p>
              Where required, Divine relies on appropriate safeguards for international data transfers, such as
              standard contractual clauses or other lawful mechanisms.
            </p>
          </section>

          {/* 12. Data Retention */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">12. Data Retention</h2>
            <p className="mb-3">
              Divine retains information for as long as reasonably necessary to operate the Service, comply with
              legal obligations, enforce its Terms and Safety Standards, and prevent abuse.
            </p>
            <p className="mb-3">
              Retention periods may vary depending on the nature of the data, including logs, moderation records,
              reports, and backup data. Some information may be retained for longer periods where required for
              legal, safety, or dispute-resolution purposes. Information about linked accounts and purchases is kept
              as described in Sections 6 and 7.
            </p>
            <p>
              Divine has no obligation to retain user content and may remove or cease storing or displaying
              content at its discretion, subject to applicable law.
            </p>
          </section>

          {/* 13. Your Rights */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">13. Your Rights</h2>
            <p className="mb-3">
              Depending on your jurisdiction, you may have the right to:
            </p>
            <ul className="list-disc pl-6 space-y-2 mb-3">
              <li>Access personal data held about you</li>
              <li>Request correction of inaccurate or incomplete data</li>
              <li>Request deletion of personal data</li>
              <li>Request restriction of processing</li>
              <li>Object to processing based on legitimate interests</li>
              <li>Request data portability</li>
              <li>Withdraw consent where processing is based on consent</li>
            </ul>
            <p className="mb-3">
              These rights may be limited in cases involving legal obligations, security considerations, or the
              decentralized nature of the Service.
            </p>
            <p className="mb-3">
              You also have the right to lodge a complaint with a supervisory authority in your jurisdiction if
              you believe your data has been processed in violation of applicable law.
            </p>
            <p>
              Requests may be submitted to{' '}
              <a href="mailto:contact@divine.video" className="text-primary hover:underline">
                contact@divine.video
              </a>.
            </p>
          </section>

          {/* 14. Automated Decision Making */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">14. Automated Decision Making</h2>
            <p>
              Divine does not engage in automated decision-making or profiling that produces legal or similarly
              significant effects on users within the meaning of applicable data protection law.
            </p>
          </section>

          {/* 15. Security */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">15. Security</h2>
            <p>
              Divine implements reasonable technical and organizational measures to protect information processed
              on Divine-controlled infrastructure. However, no system is completely secure, and Divine does not
              guarantee that information will be free from unauthorized access, loss, or alteration.
            </p>
          </section>

          {/* 16. Children */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">16. Children</h2>
            <p className="mb-3">
              Divine does not offer accounts to people under 16. A parent or legal guardian may hold their own
              account and use it with their family. Accounts approved through Divine&rsquo;s earlier
              parental-consent process on or before December 15, 2026 remain open on the terms under which they
              were approved, including any account protections that apply to them. If Divine becomes aware that
              any other account is held by someone under 16, Divine may restrict or terminate access and delete
              associated data as required or permitted by applicable law.
            </p>
            <p>The changes to this Section 16 are effective December 15, 2026.</p>
          </section>

          {/* 17. Decentralized System Notice */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">
              17. Decentralized System Notice
            </h2>
            <p>
              Because the Service interacts with decentralized networks, content may persist on independent
              relays, archives, or third-party systems even after it is removed from Divine-controlled
              infrastructure. Divine cannot guarantee deletion or control of such content. This includes the list
              of accounts you link through Divine Identity Verification, which is published to your public Nostr
              profile.
            </p>
          </section>

          {/* 18. Changes to This Policy */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">18. Changes to This Policy</h2>
            <p>
              Divine may update this Privacy Policy from time to time. Updated versions will be posted with a
              revised &ldquo;Last Updated&rdquo; date. Unless a different effective date is stated, changes will
              become effective 30 days after posting. Your continued use of the Service after the effective date
              of the updated Privacy Policy constitutes your acceptance of it.
            </p>
          </section>

          {/* 19. California Privacy Rights */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">19. California Privacy Rights</h2>
            <p className="mb-3">
              If you are a California resident, you may have certain rights under the California Consumer Privacy
              Act (CCPA), as amended by the California Privacy Rights Act (CPRA), subject to applicable
              thresholds and limitations.
            </p>
            <p className="mb-3">
              These rights may include the ability to request access to categories and specific pieces of personal
              information we have collected about you, request deletion of personal information subject to certain
              exceptions, request correction of inaccurate personal information, and opt out of the sale or
              sharing of personal information where applicable.
            </p>
            <p className="mb-3">
              Divine does not sell personal information in the traditional sense and does not share personal
              information for cross-context behavioral advertising.
            </p>
            <p className="mb-3">
              You may submit requests related to your personal information by contacting{' '}
              <a href="mailto:contact@divine.video" className="text-primary hover:underline">
                contact@divine.video
              </a>. Divine will respond in accordance with applicable law.
            </p>
            <p>
              Because the Service interacts with decentralized systems, some information may not be within
              Divine&rsquo;s control and may not be capable of being deleted or modified by Divine.
            </p>
          </section>

          {/* 20. Contact */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">20. Contact</h2>
            <p className="mb-3">
              For questions about this Privacy Policy, contact:
            </p>
            <p className="mb-1">
              <strong className="text-foreground">Verse Communications PBC dba Divine</strong>
            </p>
            <p className="mb-1">9450 SW Gemini Dr., PMB 21667</p>
            <p className="mb-1">Beaverton, OR 97008</p>
            <p>
              <a href="mailto:contact@divine.video" className="text-primary hover:underline">
                contact@divine.video
              </a>
            </p>
          </section>
        </div>
      </div>
    </MarketingLayout>
  );
}

export default PrivacyPage;
