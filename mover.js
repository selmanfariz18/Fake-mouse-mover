// Decides when the mouse mover may act: waits after Start, pauses while the
// user is using the computer, and resumes once they have been idle for a while.
// Platform access is injected so the timing can be tested without a real mouse.

const START_DELAY_MS = 10000;
const RESUME_IDLE_MS = 30000;
const MOVE_EVERY_MS = 10000;
const RETURN_AFTER_MS = 1000;
const TICK_MS = 250;
const STILL_ACTIVE_MS = 2000; // input this recent when the countdown ends means "still in use"
const CURSOR_TOLERANCE_PX = 3;
const CURSOR_SETTLE_MS = 500; // Electron may report a cached cursor position right after our own move

// deps:
//   getIdle()        -> Promise<{ ms, slackMs } | null>, time since last OS input.
//                       slackMs: how long after our own move a reading may still be caused by it.
//   getCursor()      -> { x, y }, cheap enough to poll
//   moveAway()       -> origin { x, y } to return to, or null if the move failed
//   moveBack(origin)
//   onState(state, secondsLeft)   state: countdown | running | paused | stopped
function createMover({ getIdle, getCursor, moveAway, moveBack, onState }) {
    let state = 'stopped';
    let session = 0; // bumped on start/stop so an in-flight tick can tell it is outdated
    let timer = null;
    let busy = false;
    let startAt = 0;
    let runningSince = 0;
    let nextMoveAt = 0;
    let pendingReturn = null; // { origin, at }
    let lastUserInput = 0;
    let lastOwnMove = 0;
    let knownCursor = null;
    let lastReported = '';

    function report(secondsLeft = 0) {
        const key = `${state}:${secondsLeft}`;
        if (key === lastReported) return;
        lastReported = key;
        onState(state, secondsLeft);
    }

    function detectUserInput(idle) {
        const now = Date.now();
        if (idle) {
            const inputAt = now - idle.ms;
            if (inputAt > lastOwnMove + idle.slackMs) {
                lastUserInput = Math.max(lastUserInput, inputAt);
            }
        }
        const cursor = getCursor();
        const settled = now - lastOwnMove > CURSOR_SETTLE_MS;
        if (settled && Math.hypot(cursor.x - knownCursor.x, cursor.y - knownCursor.y) > CURSOR_TOLERANCE_PX) {
            lastUserInput = now;
        }
        knownCursor = cursor;
    }

    function pause() {
        state = 'paused';
        pendingReturn = null; // the user has the cursor now, don't pull it back
    }

    function run() {
        state = 'running';
        runningSince = Date.now();
        nextMoveAt = runningSince;
    }

    function step() {
        const now = Date.now();

        if (state === 'countdown') {
            if (now < startAt) return report(Math.ceil((startAt - now) / 1000));
            if (now - lastUserInput < STILL_ACTIVE_MS) pause();
            else run();
        } else if (state === 'running' && lastUserInput > runningSince) {
            pause();
        }

        if (state === 'paused') {
            const left = lastUserInput + RESUME_IDLE_MS - now;
            if (left > 0) return report(Math.ceil(left / 1000));
            run();
        }

        report();
        if (pendingReturn) {
            if (now >= pendingReturn.at) {
                moveBack(pendingReturn.origin);
                pendingReturn = null;
                lastOwnMove = Date.now();
            }
        } else if (now >= nextMoveAt) {
            nextMoveAt = now + MOVE_EVERY_MS;
            const origin = moveAway();
            lastOwnMove = Date.now();
            if (origin) pendingReturn = { origin, at: Date.now() + RETURN_AFTER_MS };
        }
    }

    async function tick() {
        if (busy) return;
        busy = true;
        const mySession = session;
        try {
            const idle = await getIdle();
            if (mySession !== session) return;
            detectUserInput(idle);
            step();
        } catch (e) {
            console.error('❌ Mover tick failed:', e.message);
        } finally {
            busy = false;
        }
    }

    function start() {
        if (state !== 'stopped') return;
        session++;
        state = 'countdown';
        startAt = Date.now() + START_DELAY_MS;
        lastUserInput = 0;
        lastOwnMove = 0;
        pendingReturn = null;
        knownCursor = getCursor();
        report(START_DELAY_MS / 1000);
        timer = setInterval(tick, TICK_MS);
    }

    function stop() {
        session++;
        clearInterval(timer);
        timer = null;
        state = 'stopped';
        pendingReturn = null;
        report();
    }

    return { start, stop };
}

module.exports = { createMover };
