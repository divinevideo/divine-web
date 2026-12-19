// ABOUTME: Dedicated archive page telling the story of the 125 million restored classic Vines
// ABOUTME: Credits ArchiveTeam and the Internet Archive and links into the Classics feed and authenticity mission

import { Link } from 'react-router-dom';
import {
  Archive,
  ClockCounterClockwise,
  FilmStrip,
  Globe,
  Heart,
  Shield,
  Users,
} from '@phosphor-icons/react';

import { MarketingLayout } from '@/components/MarketingLayout';
import { ZendeskWidget } from '@/components/ZendeskWidget';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { usePlatformStats } from '@/hooks/usePlatformStats';

export function ArchivePage() {
  const { data: platformStats } = usePlatformStats();
  const vineVideos = platformStats?.vine_videos;
  const formattedCount = vineVideos && vineVideos > 0 ? vineVideos.toLocaleString() : undefined;

  return (
    <MarketingLayout>
      <div className="container max-w-4xl mx-auto py-8 px-4 space-y-8">
        <ZendeskWidget />

        <div className="text-center space-y-4 py-8">
          <div className="flex justify-center">
            <Archive className="h-12 w-12 text-brand-dark-green dark:text-brand-green" />
          </div>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold leading-tight">
            125 Million Vines, Restored
          </h1>
          <p className="text-xl sm:text-2xl text-muted-foreground max-w-2xl mx-auto">
            We finished importing the preserved Vine archive—giving 125 million six-second loops
            from 2013 to 2017 a permanent home on the open web.
          </p>
          {formattedCount && (
            <p className="text-sm font-medium text-brand-dark-green dark:text-brand-green">
              {formattedCount} classic Vines currently indexed in the Divine archive
            </p>
          )}
        </div>

        <Card className="border-2 border-brand-green">
          <CardHeader>
            <CardTitle className="text-3xl flex items-center gap-3">
              <ClockCounterClockwise className="h-8 w-8 text-primary" />
              How the Archive Was Saved
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-lg">
            <p>
              When Twitter shut down Vine in 2017, years of spontaneous human creativity were about
              to vanish. Volunteer archivists at{' '}
              <a
                href="https://wiki.archiveteam.org/index.php/Vine"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 font-medium"
              >
                ArchiveTeam
              </a>{' '}
              and the{' '}
              <a
                href="https://archive.org"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 font-medium"
              >
                Internet Archive
              </a>{' '}
              raced to rescue the videos before the servers went dark.
            </p>
            <p>
              Divine imported those preserved archives and completed the restoration run at{' '}
              <strong>125 million classic Vines</strong>. Because Divine is built on the open{' '}
              <a
                href="https://nostr.org"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 font-medium"
              >
                Nostr
              </a>{' '}
              protocol, this cultural history lives on decentralized infrastructure rather than
              inside a single company&apos;s walled garden.
            </p>
            <p>
              We built Divine to bring back what people loved about Vine and give creators control
              over their work and their audience.
            </p>
            <figure className="space-y-2 border-l-2 border-brand-green pl-4">
              <blockquote className="font-medium">
                <p>
                  “By bringing back Vine on a decentralized network, they are finally correcting
                  every mistake.”
                </p>
              </blockquote>
              <figcaption className="text-sm text-foreground">
                Jack Dorsey,{' '}
                <a
                  href="https://about.divine.video/blog/divine-launches-in-app-stores/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 font-medium"
                >
                  Divine’s launch release
                </a>
              </figcaption>
            </figure>
            <div className="bg-brand-dark-green p-6 rounded-lg border border-brand-green">
              <p className="text-base sm:text-lg font-medium text-brand-off-white">
                Divine is an independent open-source project with no affiliation to X (formerly
                Twitter) or the original Vine platform.
              </p>
            </div>
          </CardContent>
        </Card>

        <div className="grid md:grid-cols-2 gap-6">
          <Card className="border-2 border-brand-green">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FilmStrip className="h-6 w-6 text-primary" />
                What&apos;s Preserved
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-muted-foreground">
              <p>
                Restored Vines keep their original six-second loops, archived loop counts, captions,
                and creator attribution wherever the archive captured them.
              </p>
              <p>
                Every archived video carries an Archived badge, and unclaimed original creator
                profiles show Classic Viner until the creator reclaims their account—making it easy
                to tell pre-AI archive history from new camera-first loops recorded today.
              </p>
            </CardContent>
          </Card>

          <Card className="border-2 border-brand-green">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Users className="h-6 w-6 text-primary" />
                Archive Scope &amp; Creator Rights
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-muted-foreground">
              <p>
                Our archive import run is complete, though ArchiveTeam and the Internet Archive
                could only preserve what was reachable before Vine shut down—so not every Vine ever
                posted survived.
              </p>
              <p>
                Original creators who want to reclaim a restored profile or request removal of their
                archived videos can reach us through{' '}
                <Link
                  to="/support"
                  className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 font-medium"
                >
                  Support
                </Link>{' '}
                or review our{' '}
                <Link
                  to="/dmca"
                  className="text-brand-dark-green dark:text-brand-green underline underline-offset-2 hover:opacity-80 font-medium"
                >
                  DMCA &amp; copyright page
                </Link>
                .
              </p>
            </CardContent>
          </Card>
        </div>

        <Card className="border-2 border-primary">
          <CardHeader>
            <CardTitle className="text-3xl text-center">
              Start Watching the Archive
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <p className="text-center text-lg text-muted-foreground">
              Jump straight into the Classics feed to browse 125 million restored Vines, or read
              more about how Divine keeps new loops human-made.
            </p>
            <div className="flex flex-wrap gap-4 justify-center">
              <Button variant="sticker" size="lg" asChild>
                <Link to="/discovery/classics">
                  <FilmStrip className="h-5 w-5 mr-2" />
                  Watch Classic Vines
                </Link>
              </Button>
              <Button variant="outline" size="lg" asChild>
                <Link to="/authenticity">
                  <Shield className="h-5 w-5 mr-2" />
                  Our Authenticity Mission
                </Link>
              </Button>
              <Button variant="outline" size="lg" asChild>
                <a href="https://about.divine.video/" target="_blank" rel="noopener noreferrer">
                  <Globe className="h-5 w-5 mr-2" />
                  About Divine
                </a>
              </Button>
            </div>
            <div className="text-center pt-2">
              <p className="text-sm text-muted-foreground flex items-center justify-center gap-1.5">
                <Heart className="h-4 w-4 text-primary" />
                Preserved by ArchiveTeam and the Internet Archive. Restored for everyone.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </MarketingLayout>
  );
}

export default ArchivePage;
