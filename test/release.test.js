import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEpisode, parseRelease, releaseScore, wrongEpisode } from '../src/release.js';

test('parses services, sources, groups', () => {
  assert.deepEqual(parseRelease('Breaking.Bad.S01E01.Pilot.1080p.NF.WEB-DL.DDP5.1.H.264-playWEB.mkv'), {
    service: 'NF', source: 'WEB', res: '1080p', group: 'playweb',
  });
  assert.equal(parseRelease('Breaking.Bad.S01E01.Pilot.WEBRip.Netflix').service, 'NF');
  assert.equal(parseRelease('Dune.2021.2160p.HMAX.WEB-DL.DDP5.1').service, 'HMAX');
  assert.equal(parseRelease('Dune 2021 1080p BluRay x264-SPARKS').source, 'BLURAY');
  assert.equal(parseRelease('Max Payne 2008 DVDRip').service, null);
});

test('release score rewards same service/group, penalises other service', () => {
  const file = 'Show.S01E01.1080p.AMZN.WEB-DL-FLUX.mkv';
  assert.ok(releaseScore('Show.S01E01.1080p.AMZN.WEB-DL-FLUX', file) >= 65);
  assert.ok(releaseScore('Show.S01E01.1080p.NF.WEB-DL-NTb', file) < 0);
  assert.equal(releaseScore('', file), 0);
  assert.equal(releaseScore('anything', ''), 0);
});

test('episode parsing and wrong-episode filter', () => {
  assert.deepEqual(parseEpisode('Breaking.Bad.S04E01.720p'), { season: 4, episode: 1 });
  assert.deepEqual(parseEpisode('show 2x05 hdtv'), { season: 2, episode: 5 });
  assert.equal(wrongEpisode('Breaking.Bad.S04E01', 1, 1), true);
  assert.equal(wrongEpisode('Breaking.Bad.S01E01', 1, 1), false);
  assert.equal(wrongEpisode('Episode 1 - Box Cutter', 1, 1), false, 'unparsable names are left to timing checks');
  assert.equal(wrongEpisode('Breaking.Bad.S04E01', null, null), false, 'movies are never filtered by name');
});
