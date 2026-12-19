// ABOUTME: Page component for browsing and discovering video lists
// ABOUTME: Shows user's lists, trending lists, and allows list creation

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useVideoLists, useTrendingVideoLists, useFollowedUsersLists } from '@/hooks/useVideoLists';
import { useFollowList } from '@/hooks/useFollowList';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { Link, useNavigate } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { FilmStrip, List, TrendUp as TrendingUp, Plus, Users, VideoCamera as Video, Clock } from '@phosphor-icons/react';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { buildListPath } from '@/lib/eventRouting';
import { CreateListDialog } from '@/components/CreateListDialog';
import { CreatePeopleListDialog } from '@/components/CreatePeopleListDialog';
import { CreateSeriesDialog } from '@/components/series/CreateSeriesDialog';
import { formatDistanceToNow } from '@/lib/dateFormat';
import { getSafeProfileImage } from '@/lib/imageUtils';
import type { VideoList as VideoListModel } from '@/lib/parseVideoListFromEvent';
import { isSeriesList } from '@/lib/series';

function ListCard({ list }: { list: VideoListModel }) {
  const { t } = useTranslation();
  const author = useAuthor(list.pubkey);
  const authorMetadata = author.data?.metadata;
  const authorName = resolveDisplayName(authorMetadata, list.pubkey);

  return (
    <Card className="hover:shadow-lg transition-shadow">
      <CardHeader>
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <CardTitle className="text-lg">
              <Link
                to={buildListPath(list.pubkey, list.id)}
                className="hover:text-primary transition-colors"
              >
                {list.name}
              </Link>
            </CardTitle>
            {list.description && (
              <CardDescription className="mt-1 line-clamp-2">
                {list.description}
              </CardDescription>
            )}
          </div>
          {list.image && (
            <img
              src={list.image}
              alt={list.name}
              className="w-16 h-16 rounded object-cover ml-4"
            />
          )}
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-3">
          {/* Author */}
          <Link
            to={`/profile/${nip19.npubEncode(list.pubkey)}`}
            className="flex items-center gap-2 hover:opacity-80 transition-opacity"
          >
            <Avatar size="xs">
              <AvatarImage src={getSafeProfileImage(authorMetadata?.picture)} />
              <AvatarFallback>{authorName[0]?.toUpperCase()}</AvatarFallback>
            </Avatar>
            <span className="text-sm text-muted-foreground">{authorName}</span>
          </Link>

          {/* Stats */}
          <div className="flex items-center gap-4 text-sm">
            <div className="flex items-center gap-1">
              <Video className="h-4 w-4 text-muted-foreground" />
              <span>{t('listDetailPage.videoCount', { count: list.memberCount })}</span>
            </div>
            <div className="flex items-center gap-1">
              <Clock className="h-4 w-4 text-muted-foreground" />
              <span>{formatDistanceToNow(list.createdAt * 1000, { addSuffix: true })}</span>
            </div>
          </div>

          {/* View Button */}
          <Link to={buildListPath(list.pubkey, list.id)}>
            <Button variant="outline" size="sm" className="w-full">
              View List
            </Button>
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

function CreateListMenu({
  label,
  onCreateVideoList,
  onCreatePeopleList,
  onCreateSeries,
}: {
  label: string;
  onCreateVideoList: () => void;
  onCreatePeopleList: () => void;
  onCreateSeries: () => void;
}) {
  const { t } = useTranslation();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Plus className="h-4 w-4 mr-2" />
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onCreateVideoList}>
          <Video className="h-4 w-4 mr-2" />
          {t('listsPage.createVideoList')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onCreateSeries}>
          <FilmStrip className="h-4 w-4 mr-2" />
          {t('series.createSeriesMenuItem', { defaultValue: 'Video series' })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onCreatePeopleList}>
          <Users className="h-4 w-4 mr-2" />
          {t('listsPage.createPeopleList')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function ListsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useCurrentUser();
  const { data: rawUserLists, isLoading: userListsLoading } = useVideoLists(user?.pubkey);
  const { data: rawTrendingLists, isLoading: trendingLoading } = useTrendingVideoLists();
  const [showCreateVideoDialog, setShowCreateVideoDialog] = useState(false);
  const [showCreatePeopleDialog, setShowCreatePeopleDialog] = useState(false);
  const [showCreateSeriesDialog, setShowCreateSeriesDialog] = useState(false);
  const { data: followedPubkeys } = useFollowList();
  const { data: rawFollowedUsersLists, isLoading: discoverLoading } = useFollowedUsersLists(followedPubkeys);
  const userLists = rawUserLists?.filter((list) => !isSeriesList(list));
  const trendingLists = rawTrendingLists?.filter((list) => !isSeriesList(list));
  const followedUsersLists = rawFollowedUsersLists?.filter((list) => !isSeriesList(list));

  return (
    <div className="container max-w-6xl mx-auto px-4 py-8">
      {/* Header */}
      <div className="mb-8">
        <div className="flex items-center justify-between mb-4">
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <List className="h-8 w-8" />
            Video Lists
          </h1>
          {user && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="outline" asChild>
                <Link to={`/series/${user.pubkey}`}>
                  <FilmStrip className="mr-2 h-4 w-4" aria-hidden="true" />
                  {t('series.shelfHeading', { defaultValue: 'Series' })}
                </Link>
              </Button>
              <CreateListMenu
                label={t('listsPage.createList')}
                onCreateVideoList={() => setShowCreateVideoDialog(true)}
                onCreatePeopleList={() => setShowCreatePeopleDialog(true)}
                onCreateSeries={() => setShowCreateSeriesDialog(true)}
              />
            </div>
          )}
        </div>
        <p className="text-muted-foreground">
          Discover curated collections of videos from the community
        </p>
      </div>

      {/* Tabs */}
      <Tabs defaultValue={user ? 'my-lists' : 'trending'} className="space-y-6">
        <TabsList>
          {user && (
            <TabsTrigger value="my-lists">
              <List className="h-4 w-4 mr-2" />
              My Lists
            </TabsTrigger>
          )}
          <TabsTrigger value="trending">
            <TrendingUp className="h-4 w-4 mr-2" />
            Trending
          </TabsTrigger>
          <TabsTrigger value="discover">
            <Users className="h-4 w-4 mr-2" />
            Discover
          </TabsTrigger>
        </TabsList>

        {/* My Lists Tab */}
        {user && (
          <TabsContent value="my-lists" className="space-y-6">
            {userListsLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {[...Array(3)].map((_, i) => (
                  <Card key={i}>
                    <CardHeader>
                      <Skeleton className="h-6 w-32" />
                      <Skeleton className="h-4 w-full mt-2" />
                    </CardHeader>
                    <CardContent>
                      <Skeleton className="h-8 w-full" />
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : userLists && userLists.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {userLists.map((list) => (
                  <ListCard key={`${list.pubkey}-${list.id}`} list={list} />
                ))}
              </div>
            ) : (
              <Card className="border-dashed">
                <CardContent className="py-12 text-center">
                  <List className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                  <p className="text-muted-foreground mb-4">
                    You haven't created any lists yet
                  </p>
                  <CreateListMenu
                    label={t('listsPage.createFirstList')}
                    onCreateVideoList={() => setShowCreateVideoDialog(true)}
                    onCreatePeopleList={() => setShowCreatePeopleDialog(true)}
                    onCreateSeries={() => setShowCreateSeriesDialog(true)}
                  />
                </CardContent>
              </Card>
            )}
          </TabsContent>
        )}

        {/* Trending Tab */}
        <TabsContent value="trending" className="space-y-6">
          {trendingLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[...Array(6)].map((_, i) => (
                <Card key={i}>
                  <CardHeader>
                    <Skeleton className="h-6 w-32" />
                    <Skeleton className="h-4 w-full mt-2" />
                  </CardHeader>
                  <CardContent>
                    <Skeleton className="h-8 w-full" />
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : trendingLists && trendingLists.length > 0 ? (
            <>
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <TrendingUp className="h-4 w-4" />
                <span>Most popular lists from the past week</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {trendingLists.map((list) => (
                  <ListCard key={`${list.pubkey}-${list.id}`} list={list} />
                ))}
              </div>
            </>
          ) : (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center">
                <TrendingUp className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-muted-foreground">
                  No lists trending right now. Be the curator we need.
                </p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Discover Tab */}
        <TabsContent value="discover" className="space-y-6">
          {!user ? (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center">
                <Users className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-muted-foreground mb-4">
                  Log in to see what your people are curating.
                </p>
              </CardContent>
            </Card>
          ) : discoverLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[...Array(6)].map((_, i) => (
                <Card key={i}>
                  <CardHeader>
                    <Skeleton className="h-6 w-32" />
                    <Skeleton className="h-4 w-full mt-2" />
                  </CardHeader>
                  <CardContent>
                    <Skeleton className="h-8 w-full" />
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : followedUsersLists && followedUsersLists.length > 0 ? (
            <>
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Users className="h-4 w-4" />
                <span>Lists from people you follow</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {followedUsersLists.map((list) => (
                  <ListCard key={`${list.pubkey}-${list.id}`} list={list} />
                ))}
              </div>
            </>
          ) : followedPubkeys && followedPubkeys.length > 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center">
                <Users className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-muted-foreground">
                  Nobody you follow has dropped a list yet.
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  Circle back soon, or poke around trending.
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center">
                <Users className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-muted-foreground mb-4">
                  Follow a few creators — their lists land here.
                </p>
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      {showCreateVideoDialog && (
        <CreateListDialog
          open={showCreateVideoDialog}
          onClose={() => setShowCreateVideoDialog(false)}
        />
      )}

      {showCreatePeopleDialog && (
        <CreatePeopleListDialog
          open={showCreatePeopleDialog}
          onOpenChange={setShowCreatePeopleDialog}
        />
      )}

      {showCreateSeriesDialog && (
        <CreateSeriesDialog
          open={showCreateSeriesDialog}
          onClose={() => setShowCreateSeriesDialog(false)}
          onCreated={(created) => navigate(buildListPath(created.pubkey, created.id), {
            state: { initialList: created },
          })}
        />
      )}
    </div>
  );
}
