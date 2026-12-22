import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('a sent broadcast shows the supervisor notification toast', async () => {
  const [widget, dashboard, toast] = await Promise.all([
    read('components/dashboards/BroadcastWidget.tsx'),
    read('components/dashboards/SupervisorDashboard.tsx'),
    read('components/supervisor/SupervisorJoinNotifications.tsx'),
  ]);

  assert.match(
    widget,
    /const handlePublishComplete = useCallback\(\(\) => \{[^}]*clearAudio\(\);[^}]*onPublished\?\.\(\);/s
  );
  assert.match(widget, /onPublished\?: \(\) => void;/);
  assert.match(dashboard, /<BroadcastWidget[^>]*onPublished=\{\(\) => setBroadcastSent\(true\)\}/);
  assert.match(dashboard, /notice=\{broadcastSent \? \{ title: 'Broadcast sent', message: 'Your broadcast was sent successfully\.' \} : null\}/);
  assert.match(dashboard, /onDismissNotice=\{\(\) => setBroadcastSent\(false\)\}/);
  assert.match(toast, /if \(notice\) \{\s+onDismissNotice\?\.\(\);\s+return;\s+\}/);
  assert.match(toast, /\{title\}/);
  assert.match(toast, /\{message\}/);
  assert.match(toast, /aria-label=\{notice \? 'Broadcast notification' : 'New student notification'\}/);
});
