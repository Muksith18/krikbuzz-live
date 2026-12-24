import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMatchFeed } from '../hooks/useMatchFeed';
import { Scorebug } from '../components/Scorebug';
import { Feed } from '../components/Feed';
import { ScorecardView } from '../components/ScorecardView';
import { Announcer } from '../components/Announcer';
import { ConnectionPill, EmptyState, ErrorState, Skeleton } from '../components/States';
import { Tabs, TabPanel, TAB_ICONS, type TabDef } from '../components/Tabs';
import { PredictPanel } from '../components/PredictPanel';
import { LeaderboardPanel } from '../components/LeaderboardPanel';
import { ChatPanel } from '../components/ChatPanel';
import { AskPanel } from '../components/AskPanel';
import { SummaryCard } from '../components/SummaryCard';
import { KeyStats } from '../components/KeyStats';
import { Graphs } from '../components/Graphs';
import { WicketAlerts } from '../components/WicketAlerts';

const TABS: TabDef[] = [
  { id: 'live', label: 'Live', icon: TAB_ICONS.live },
  { id: 'scorecard', label: 'Scorecard', short: 'Card', icon: TAB_ICONS.scorecard },
  { id: 'predict', label: 'Predict', icon: TAB_ICONS.predict },
  { id: 'table', label: 'Leaderboard', short: 'Table', icon: TAB_ICONS.table },
  { id: 'chat', label: 'Chat', icon: TAB_ICONS.chat },
  { id: 'ask', label: 'Ask', icon: TAB_ICONS.ask },
];

export function Match() {
  const { id = 'demo' } = useParams();
  const feed = useMatchFeed(id);
  const [tab, setTab] = useState('live');
  const { summary, balls } = feed;

  // The 'caught up' note is a short toast: it disappears by itself after 5 seconds.
  const { caughtUp, dismissCaughtUp } = feed;
  useEffect(() => {
    if (caughtUp === null) return;
    const t = setTimeout(dismissCaughtUp, 5000);
    return () => clearTimeout(t);
  }, [caughtUp, dismissCaughtUp]);

  if (feed.error && !summary) {
    return (
      <div className="space-y-4">
        <h1 className="font-score text-3xl font-bold">Match</h1>
        <ErrorState message={feed.error} onRetry={feed.retry} />
      </div>
    );
  }
  if (!summary) {
    return (
      <div className="space-y-4" aria-busy="true">
        <h1 className="sr-only">Loading match</h1>
        <Skeleton className="h-[19rem]" />
        <Skeleton className="h-11 w-2/3" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="w-full min-w-0 truncate font-score text-lg font-semibold text-haze sm:w-auto sm:text-2xl">{summary.title}</h1>
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
          <ConnectionPill state={feed.conn} fans={feed.fans} />
          {summary.status === 'live' && <WicketAlerts matchId={id} />}
        </div>
      </div>

      {feed.conn !== 'live' && feed.conn !== 'connecting' && (
        <p role="status" className="rounded-lg bg-stand-2 px-3 py-2 text-sm">
          {feed.conn === 'offline'
            ? "You're offline. We'll catch you up on every ball as soon as you reconnect."
            : feed.conn === 'reconnecting'
              ? 'Connection dropped. Reconnecting; no balls will be missed.'
              : 'Catching up on missed balls…'}
        </p>
      )}
      {feed.caughtUp !== null && feed.caughtUp >= 3 && feed.conn === 'live' && (
        <p role="status" className="flex items-center justify-between gap-2 rounded-lg bg-turf/20 px-3 py-1 text-sm text-turf-ink">
          Caught up on {feed.caughtUp} ball{feed.caughtUp === 1 ? '' : 's'} you missed.
          <button type="button" onClick={feed.dismissCaughtUp} className="min-h-11 rounded px-2 underline underline-offset-4">
            Dismiss
          </button>
        </p>
      )}

      {summary.status === 'upcoming' && !balls.length ? (
        <EmptyState title="This match hasn't started">The scoreboard, predictions and chat open when the first ball is bowled.</EmptyState>
      ) : (
        <Scorebug summary={summary} balls={balls} />
      )}

      <Tabs tabs={TABS} active={tab} onChange={setTab} label="Match sections" />
      <TabPanel id="live" active={tab}>
        <div className="space-y-4">
          <KeyStats balls={balls} />
          <SummaryCard matchId={id} subscribe={feed.subscribe} />
          <Feed balls={balls} />
        </div>
      </TabPanel>
      <TabPanel id="predict" active={tab}>
        <PredictPanel matchId={id} summary={summary} subscribe={feed.subscribe} />
      </TabPanel>
      <TabPanel id="table" active={tab}>
        <LeaderboardPanel matchId={id} subscribe={feed.subscribe} />
      </TabPanel>
      <TabPanel id="chat" active={tab}>
        <ChatPanel matchId={id} subscribe={feed.subscribe} />
      </TabPanel>
      <TabPanel id="ask" active={tab}>
        <AskPanel matchId={id} />
      </TabPanel>
      <TabPanel id="scorecard" active={tab}>
        <div className="space-y-6">
          <Graphs balls={balls} />
          <ScorecardView matchId={id} version={summary.lastSeq} />
        </div>
      </TabPanel>
      <Announcer balls={balls} />
    </div>
  );
}
