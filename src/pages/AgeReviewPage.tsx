// ABOUTME: External moderation-flow page at /age-review for accounts flagged as possibly under 16
// ABOUTME: Deadline-shaped: 15-day window, under-16 outcome, 16+ mistake-flag; policy context lives at /kids

import {
  Info,
  Hourglass,
  EnvelopeSimple,
  ShieldCheck,
  Path,
  HouseLine,
  Heart,
  ArrowSquareOut,
} from "@phosphor-icons/react";

import { MarketingLayout } from "@/components/MarketingLayout";
import {
  Anchor,
  AnchorNav,
  BackToTopButton,
  SectionHero,
  staticPageLinkCardClass,
  SupportEmailButton,
  type SectionAnchor,
} from "@/components/static-pages";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { buildMailtoLink } from "@/lib/mailto";

const SUPPORT_EMAIL = "support@divine.video";
const REVIEW_WINDOW_DAYS = 15;

const SECTIONS: SectionAnchor[] = [
  { id: "under-16", title: "If you're under 16" },
  { id: "path-16-plus", title: "If you're 16 or older" },
  { id: "no-response", title: "If we don't hear from you" },
];

// 16-or-older "flagged by mistake" path. Shared so the inline link and the
// button below it open the same prefilled message.
const MISTAKE_REVIEW_EMAIL_SUBJECT =
  "I am 16 or older and think this account was flagged by mistake";
const MISTAKE_REVIEW_EMAIL_BODY =
  "Hi Divine support,\n\nI'm 16 or older and I think this account was flagged by mistake.\n\nAccount username or link:\n\nAny helpful context:\n\nThanks,";
const MISTAKE_REVIEW_MAILTO = buildMailtoLink(
  SUPPORT_EMAIL,
  MISTAKE_REVIEW_EMAIL_SUBJECT,
  MISTAKE_REVIEW_EMAIL_BODY,
);

export function AgeReviewPage() {
  return (
    <MarketingLayout>
      <BackToTopButton />

      {/* Hero */}
      <section className="bg-brand-dark-green text-brand-off-white">
        <div className="container mx-auto px-4 py-16 md:py-20 max-w-4xl">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-brand-green mb-6">
            <Info weight="fill" className="h-4 w-4" />
            <span>Account review</span>
          </div>
          <h1 className="font-display font-extrabold tracking-tight text-4xl md:text-5xl leading-[1.05] text-brand-off-white mb-6">
            Your account is under review
          </h1>
          <p className="text-lg md:text-xl text-brand-light-green max-w-3xl leading-relaxed">
            We think you might be under 16, so we have paused your account
            while we check. If you're 16 or older, or your family was
            approved through Divine Greenlight on or before December 15,
            2026, tell us within{" "}
            <strong className="text-brand-off-white">
              {REVIEW_WINDOW_DAYS} days
            </strong>{" "}
            of the in-app notice.
          </p>
          <p className="text-base md:text-lg text-brand-off-white/80 max-w-3xl leading-relaxed mt-4">
            While we are checking, you can read this page and email us, but
            you can't post or interact. If we don't hear from you within{" "}
            {REVIEW_WINDOW_DAYS} days, Divine's team reviews your account and
            decides what happens to it. If we believe the account belongs to
            someone under 13, it can close at the deadline instead, as
            described below.
          </p>

          <AnchorNav sections={SECTIONS} />
        </div>
      </section>

      <div className="container mx-auto px-4 py-14 md:py-16 max-w-4xl space-y-14">
        {/* Note for under-13 readers—placed first so a kid reading the
            page lands on this before the sections below. Intentionally not
            a path-shaped card (no CardHeader, no mailto button)—the action
            paths below don't apply, and emailing doesn't pause the clock
            for under-13. */}
        <Card variant="brand">
          <CardContent className="pt-6 space-y-3 text-base leading-relaxed">
            <div className="flex items-center gap-2 text-sm font-semibold text-brand-dark-green dark:text-brand-green">
              <Heart weight="fill" className="h-4 w-4" />
              <span>A note for anyone under 13 reading this</span>
            </div>
            <p>
              We're sorry. Divine cannot offer accounts to kids under 13.
              Once we confirm or otherwise learn that an account holder is
              under 13, we're required to close the account and delete the
              data we hold within 15 days. Emailing us or asking to keep the
              account open cannot change that requirement. Where the rules
              allow, you can come back and create a new account when you're
              16 or older.
            </p>
          </CardContent>
        </Card>

        {/* 1. Under-16 outcome */}
        <Anchor id="under-16">
          <SectionHero
            eyebrow="If you're under 16"
            icon={<Hourglass weight="fill" className="h-7 w-7" />}
            title="Divine accounts are for people 16 and older"
            lead="Divine doesn't offer accounts to people under 16. If the review finds this account belongs to someone under 16 and wasn't approved through Divine Greenlight on or before December 15, 2026, we close it. You can make a new account when you're 16."
          />

          <Card variant="brand" accent="green">
            <CardContent className="pt-6 space-y-3 text-base leading-relaxed">
              <p>
                Divine Greenlight, the parent-supported path for teens 13-15,
                ended on December 15, 2026. Divine doesn't take new Divine
                Greenlight requests.
              </p>
              <p>
                If your family was approved through Divine Greenlight on or
                before December 15, 2026, nothing changes. Your account stays
                open with the same protections. When your teen turns 16, a
                parent or guardian can email{" "}
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 break-all"
                >
                  {SUPPORT_EMAIL}
                </a>{" "}
                to ask for those protections to be lifted.
              </p>
              <p>
                Reports that an account approved through Divine Greenlight
                belongs to someone under 16 are cleared automatically, so
                those accounts shouldn't normally reach this review. If your
                family was approved on or before December 15, 2026 and you got
                this notice anyway, a parent or guardian should email{" "}
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 break-all"
                >
                  {SUPPORT_EMAIL}
                </a>{" "}
                and say the account was approved through Divine Greenlight.
                Support will check the approval.
              </p>
              <p>
                If you already emailed support about this account, the team
                will reply in that email thread.
              </p>
            </CardContent>
          </Card>
        </Anchor>

        {/* 2. 16+ mistake path */}
        <Anchor id="path-16-plus">
          <SectionHero
            eyebrow="For users 16 or older"
            icon={<ShieldCheck weight="fill" className="h-7 w-7" />}
            title="If you're 16 or older and this is a mistake"
            lead={`Reviews can be triggered by signals that don't always land on the right account. If you're 16 or older and the account was flagged in error, send a short email within ${REVIEW_WINDOW_DAYS} days and the team will take another look.`}
          />

          <Card variant="brand" accent="pink">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-xl">
                <EnvelopeSimple weight="fill" className="h-5 w-5 text-brand-pink" />
                What to send Divine support
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-base leading-relaxed">
              <ol className="space-y-3 list-none pl-0">
                <li className="flex items-start gap-3">
                  <span
                    className="flex-shrink-0 font-extrabold text-brand-dark-green dark:text-brand-green w-6 leading-7 tabular-nums"
                    aria-hidden="true"
                  >
                    1.
                  </span>
                  <span>
                    Email{" "}
                    <a
                      href={MISTAKE_REVIEW_MAILTO}
                      className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 break-all"
                    >
                      {SUPPORT_EMAIL}
                    </a>{" "}
                    with the subject line{" "}
                    <span className="font-medium">
                      "I am 16 or older and think this account was flagged
                      by mistake."
                    </span>
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span
                    className="flex-shrink-0 font-extrabold text-brand-dark-green dark:text-brand-green w-6 leading-7 tabular-nums"
                    aria-hidden="true"
                  >
                    2.
                  </span>
                  <span>Say briefly that you are 16 or older.</span>
                </li>
                <li className="flex items-start gap-3">
                  <span
                    className="flex-shrink-0 font-extrabold text-brand-dark-green dark:text-brand-green w-6 leading-7 tabular-nums"
                    aria-hidden="true"
                  >
                    3.
                  </span>
                  <span>
                    Include the account's username or a link to its
                    profile.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span
                    className="flex-shrink-0 font-extrabold text-brand-dark-green dark:text-brand-green w-6 leading-7 tabular-nums"
                    aria-hidden="true"
                  >
                    4.
                  </span>
                  <span>
                    Add any context that might be helpful—anything you
                    think the team should know. Please don't include government IDs, payment-card numbers, school records, medical information, passwords, Social Security numbers, or other sensitive documents.
                  </span>
                </li>
              </ol>

              <p className="text-muted-foreground">
                Keep it short. The team will review and reply with next steps.
              </p>

              <div className="pt-2">
                <SupportEmailButton
                  href={MISTAKE_REVIEW_MAILTO}
                  label={`Email ${SUPPORT_EMAIL}`}
                />
              </div>
            </CardContent>
          </Card>
        </Anchor>

        {/* 3. No-response section—what happens when the clock runs out */}
        <Anchor id="no-response">
          <SectionHero
            eyebrow="If we don't hear from you"
            icon={<Path weight="fill" className="h-7 w-7" />}
            title={`What happens after ${REVIEW_WINDOW_DAYS} days with no response`}
            lead={`After ${REVIEW_WINDOW_DAYS} days with no reply, Divine's team reviews your account, unless we believe it belongs to someone under 13 (see the note above). If the team finds it belongs to someone under 16 and it wasn't approved through Divine Greenlight on or before December 15, 2026, we close it and delete what we hold about you, and it doesn't come back.`}
          />

          <Card variant="brand" accent="orange">
            <CardContent className="pt-6 space-y-3 text-base leading-relaxed">
              <p>If the team closes the account:</p>
              <ul className="space-y-2 list-disc pl-5 marker:text-brand-orange">
                <li>
                  We delete your profile, your videos, your comments and your
                  follow lists, along with your email address and the network
                  information we have on file. A minimal amount is retained for
                  legal and safety reasons.
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer underline underline-offset-2">
                      The exact policy details
                    </summary>
                    <p className="mt-2">
                      Support closes the account and deletes everything tied to
                      it from Divine's infrastructure—profile, videos,
                      comments, follow lists, and any email or IP-derived data
                      on file, except information Divine is required or permitted to keep for legal, safety, security, fraud-prevention, dispute-resolution, or compliance purposes.
                    </p>
                  </details>
                </li>
                <li>
                  Divine issues a deletion request across the Nostr network.
                  Copies of videos that propagated to relays Divine doesn't
                  operate may persist outside Divine's reach.
                </li>
                <li>
                  The same person can create a new account when they're 16
                  or older—but the closed account itself doesn't return.
                </li>
              </ul>
              <p className="text-sm text-muted-foreground pt-2">
                For accounts flagged in error as belonging to someone under 16, an email from the account holder stating that they are 16 or older goes to Divine's team. Unless we believe the account belongs to someone under 13, it is not closed without a person reviewing it. If you're 16 or older and think your account was flagged as under 13, email as soon as you can so support can review it before the deadline. An email alone doesn't pause the deadline. For accounts approved through Divine Greenlight on or before December 15, 2026, a parent or guardian should email {SUPPORT_EMAIL} and say the account was approved through Divine Greenlight; support will check the approval. An email does not pause closure of an account once Divine confirms or has actual knowledge that the account holder is under 13.
              </p>
            </CardContent>
          </Card>
        </Anchor>

        {/* 4. Link to broader policy at /kids */}
        <Anchor id="more-context">
          <SectionHero
            eyebrow="More context"
            icon={<HouseLine weight="fill" className="h-7 w-7" />}
            title="Want to understand the broader policy?"
            lead="The full picture—how families can use Divine together on a parent-held account, what happens to under-13 accounts, and why Divine works this way—lives on the kids policy page."
          />

          <a
            href="/kids"
            className={staticPageLinkCardClass("green")}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display font-extrabold tracking-tight text-xl text-brand-dark-green dark:text-brand-off-white">
                  Open the kids policy page
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Policy explainer, family-account guidance, and the longer
                  read at{" "}
                  <span className="font-medium text-brand-dark-green dark:text-brand-green">
                    divine.video/kids
                  </span>
                  .
                </p>
              </div>
              <ArrowSquareOut className="h-5 w-5 flex-shrink-0 text-brand-dark-green dark:text-brand-green group-hover:translate-x-0.5 transition-transform" />
            </div>
          </a>
        </Anchor>

        {/* Closing note */}
        <div className="pt-8 border-t border-brand-dark-green/10 dark:border-brand-green/20">
          <p className="text-sm text-muted-foreground leading-relaxed">
            If you sent an email and haven't heard back, email{" "}
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 break-all"
            >
              {SUPPORT_EMAIL}
            </a>{" "}
            again. The team would rather hear from you twice than miss a
            message. If your first email was sent within the 15-day window, include the date and address you sent it so Divine can confirm the timing.
          </p>
        </div>
      </div>
    </MarketingLayout>
  );
}

export default AgeReviewPage;
