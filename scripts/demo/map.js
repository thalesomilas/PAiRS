// The project map: subsystems, then colour by risk, churn, tests and
// anti-patterns, and a module's card.
const { sleep, signal, run, x, start } = require('./common');
const plan = JSON.parse(process.env.PAIRS_DEMO_PLAN || '[]');

exports.run = async () => {
  await start();
  await run('pairs.moduleMap');
  await sleep(4000);
  await run('notifications.clearAll');
  signal('start');
  await sleep(2500);
  // [x, y, waitMs] clicks, or ['key', name, waitMs]; tuned to the 1280x720 film.
  for (const step of plan) {
    if (step[0] === 'key') x('key', step[1]);
    else x('click', step[0], step[1]);
    await sleep(step[2] ?? 2500);
  }
  await sleep(2000);
  signal('stop');
  await sleep(1500);
};
