// ABOUTME: Safety Standards page for Divine
// ABOUTME: Documents content policies, enforcement practices, and user safety tools

import { ZendeskWidget } from '@/components/ZendeskWidget';
import { MarketingLayout } from '@/components/MarketingLayout';
import { useTranslation } from 'react-i18next';

export function SafetyPage() {
  const { t } = useTranslation('safety');

  return (
    <MarketingLayout>
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <ZendeskWidget />
        <h1 className="text-4xl font-extrabold mb-4">{t('title')}</h1>
        <p className="text-muted-foreground mb-8">{t('updated')}</p>

        <div className="space-y-8 text-muted-foreground leading-relaxed">
          {/* 1. Overview */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.overview')}</h2>
            <p className="mb-3">
              These Safety Standards describe the rules and enforcement practices that apply to use of the
              Divine app, published on Google Play as Divine (co.openvine.app) (the &ldquo;Service&rdquo;). The
              Service is provided by Verse Communications PBC dba Divine (&ldquo;Divine&rdquo;), listed as the
              developer on Google Play as Verse Communication PBC. These standards are incorporated into and form
              part of the Terms of Service.
            </p>
            <p>
              Divine enforces these standards within Divine-controlled infrastructure. Because the Service
              operates on decentralized systems, enforcement actions may not affect content or activity outside
              Divine-operated interfaces.
            </p>
          </section>

          {/* 2. Definitions */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.definitions')}</h2>
            <p className="mb-3">
              <strong className="text-foreground">&ldquo;Divine-controlled infrastructure&rdquo;</strong> means
              websites, apps, relays, media storage, APIs, and other systems owned or controlled by Divine.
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

          {/* 3. Prohibited Content and Conduct */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.prohibited')}</h2>
            <p className="mb-3">
              Users may not use the Service to create, publish, distribute, or facilitate content or activity
              that is unlawful, harmful, violates applicable law, or violates the Terms of Service.
            </p>
            <p className="mb-3">
              This includes, without limitation, content involving child sexual abuse or exploitation, harassment
              or abuse, credible threats of violence, non-consensual intimate imagery, doxxing or disclosure of
              private information, scams or fraud, malware, impersonation, or deceptive conduct.
            </p>
            <p>
              Users may not use synthetic, manipulated, or AI-generated media in a manner that deceives,
              impersonates, exploits, or materially misleads others.
            </p>
          </section>

          {/* 4. Child Safety */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.childSafety')}</h2>
            <p className="mb-3">
              Divine prohibits child sexual abuse and exploitation (CSAE) and child sexual abuse material (CSAM)
              on the Service, and maintains a zero-tolerance policy for both. CSAE includes content or behavior
              that sexually exploits, abuses, or endangers children, such as grooming a child for sexual
              exploitation, sextorting a child, or trafficking a child for sex.
            </p>
            <p className="mb-3">
              Divine may remove such content from Divine-controlled infrastructure, suspend or terminate the
              accounts involved, restrict access, and preserve evidence. Divine complies with applicable child
              safety laws, including by reporting apparent CSAM to the National Center for Missing &amp; Exploited
              Children (NCMEC) and other relevant authorities.
            </p>
            <p className="mb-3">
              To report CSAE or CSAM in the app, use the report option on the video, comment, or profile and choose
              the child safety or child sexual abuse reason.
            </p>
            <p>
              To report child safety concerns or reach our child safety point of contact regarding child sexual
              abuse and exploitation (CSAE) prevention and compliance, email{' '}
              <a href="mailto:support@divine.video" className="text-foreground underline underline-offset-2 font-medium">support@divine.video</a>{' '}
              or{' '}
              <a href="mailto:support@rabblelabs.com" className="text-foreground underline underline-offset-2 font-medium">support@rabblelabs.com</a>.
              Do not attach or forward suspected child sexual abuse material (CSAM). Include a username and
              where you saw the content instead.
            </p>
          </section>

          {/* 5. Mature Content */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.matureContent')}</h2>
            <p>
              Certain mature content may be restricted, hidden by default, or made available only to users who
              meet applicable age requirements. Users are responsible for complying with all age restrictions.
            </p>
          </section>

          {/* 6. Platform Integrity and Abuse */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.integrity')}</h2>
            <p>
              Users may not interfere with the operation or integrity of the Service, including by circumventing
              safeguards, engaging in coordinated manipulation, or using automation or bulk activity in ways that
              degrade the Service or harm users.
            </p>
          </section>

          {/* 7. Enforcement */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.enforcement')}</h2>
            <p className="mb-3">
              Divine has no tolerance for objectionable content or abusive users. Divine may take action in
              response to violations of these Safety Standards, including removing or limiting content within
              Divine-controlled infrastructure, restricting, suspending, or ejecting offending accounts,
              disabling features, or taking other actions reasonably necessary to protect users and the Service.
              Actions may include limiting visibility or access to content within Divine-controlled interfaces
              without removing the underlying content from decentralized networks.
            </p>
            <p className="mb-3">
              In cases involving imminent harm, credible threats, or illegal activity, Divine may take immediate
              action, including removal of content and referral to appropriate authorities.
            </p>
            <p>
              Divine may also cooperate with law enforcement or other authorities where required or appropriate.
            </p>
          </section>

          {/* 8. Moderation Methods */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.moderation')}</h2>
            <p>
              Divine may use automated tools, third-party systems, human review, and other methods to identify
              and address violations. These systems are not perfect, and Divine does not guarantee that all
              violations will be detected or prevented. Divine has no general obligation to monitor all content or
              proactively detect all violations.
            </p>
          </section>

          {/* 9. Reporting */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.reporting')}</h2>
            <p>
              Users may report content or accounts through tools made available in the Service. Divine reviews
              reports of objectionable content within 24 hours; content found to violate these Safety Standards
              or our Terms of Service is removed from Divine-controlled infrastructure, and the responsible
              account is suspended or ejected.
            </p>
          </section>

          {/* 10. User Controls */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.userControls')}</h2>
            <p>
              The Service may provide tools such as blocking, muting, filtering, and moderation lists that allow
              users to manage their experience. These controls apply within Divine-operated interfaces as
              implemented by Divine.
            </p>
          </section>

          {/* 11. Decentralization Limitation */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.decentralization')}</h2>
            <p className="mb-3">
              Enforcement actions apply only within Divine-controlled infrastructure and do not extend to
              independent relays, clients, or third-party systems. Because the Service interacts with
              decentralized systems, content or accounts removed or restricted within Divine-controlled
              infrastructure may remain visible or accessible through other clients, relays, or third-party
              systems. Divine does not control how independent operators handle content.
            </p>
            <p>
              For simple steps and limits, see{' '}
              <a href="/delete-account" className="text-primary hover:underline font-medium">how account deletion works</a>.
            </p>
          </section>

          {/* 12. Automated Decision-Making */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.automated')}</h2>
            <p>
              Divine does not engage in automated decision-making or profiling that produces legal or similarly
              significant effects on users within the meaning of applicable data protection law.
            </p>
          </section>

          {/* 13. Appeals */}
          <section id="appeals" className="scroll-mt-24">
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.appeals')}</h2>
            <p>
              Divine may, but is not obligated to, review requests to reconsider moderation decisions.
            </p>
          </section>

          {/* 14. Updates */}
          <section>
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.updates')}</h2>
            <p>
              These Safety Standards may be updated from time to time. When we do, we will post the updated
              version and revise the &ldquo;Last Updated&rdquo; date above. Unless a different effective date is
              stated, changes will become effective 30 days after posting. Your continued use of the Service after
              the effective date of the updated Safety Standards constitutes your acceptance of them.
            </p>
          </section>

          {/* 15. Contact */}
          <section id="contact" className="scroll-mt-24">
            <h2 className="text-2xl font-extrabold text-foreground mb-3">{t('sections.contact')}</h2>
            <p>
              For safety questions, reports, or child safety compliance inquiries, email{' '}
              <a href="mailto:support@divine.video" className="text-foreground underline underline-offset-2 font-medium">support@divine.video</a>{' '}
              or{' '}
              <a href="mailto:support@rabblelabs.com" className="text-foreground underline underline-offset-2 font-medium">support@rabblelabs.com</a>.
              Do not attach or forward suspected child sexual abuse material (CSAM). Include a username and
              where you saw the content instead.
            </p>
          </section>
        </div>
      </div>
    </MarketingLayout>
  );
}

export default SafetyPage;
