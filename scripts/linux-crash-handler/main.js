'use strict';

const fs = require('fs');
const { spawn } = require('child_process');

const transientOpenErrors = new Set(['ENOENT', 'ENXIO']);
const maxFlushAttempts = 200;

let socketName = '';
let pendingMessages = [];
let flushTimer = null;
let flushAttempts = 0;

function tryWriteMessage(buffer) {
  let fd;
  try {
    fd = fs.openSync(socketName, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
  } catch (error) {
    if (transientOpenErrors.has(error.code)) return false;
    console.warn('[crash-handler] Failed to open IPC FIFO', error);
    return true;
  }

  try {
    if (!fs.fstatSync(fd).isFIFO()) return false;
    fs.writeSync(fd, buffer, 0, buffer.length, null);
  } catch (error) {
    console.warn('[crash-handler] Failed to write message', error);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

function flushPendingMessages() {
  flushTimer = null;

  while (pendingMessages.length) {
    if (!tryWriteMessage(pendingMessages[0])) {
      flushAttempts += 1;
      if (flushAttempts >= maxFlushAttempts) {
        console.warn('[crash-handler] Dropping messages because the IPC FIFO did not become ready');
        pendingMessages = [];
        flushAttempts = 0;
        return;
      }
      scheduleFlush();
      return;
    }
    pendingMessages.shift();
  }

  flushAttempts = 0;
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flushPendingMessages, 25);
  if (flushTimer.unref) flushTimer.unref();
}

function writeMessage(buffer) {
  const message = Buffer.from(buffer);
  if (pendingMessages.length || !tryWriteMessage(message)) {
    pendingMessages.push(message);
    scheduleFlush();
  }
}

function registerProcess(pid, isCritical = false) {
  const buffer = Buffer.alloc(6);
  buffer.writeUInt8(0, 0);
  buffer.writeUInt8(isCritical ? 1 : 0, 1);
  buffer.writeUInt32LE(pid, 2);
  writeMessage(buffer);
}

function unregisterProcess(pid) {
  const buffer = Buffer.alloc(5);
  buffer.writeUInt8(1, 0);
  buffer.writeUInt32LE(pid, 1);
  writeMessage(buffer);
}

async function terminateCrashHandler(pid) {
  unregisterProcess(pid);
}

function startCrashHandler(workingDirectory, version, isDevEnv, cachePath = '', socketPrefix = '') {
  socketName = socketPrefix ? `/tmp/${socketPrefix}-crash-handler` : '/tmp/slobs-crash-handler';

  try {
    fs.unlinkSync(socketName);
  } catch (error) {
    // A missing socket is expected on first start.
  }

  const moduleDirectory =
    workingDirectory.replace('app.asar', 'app.asar.unpacked') + '/node_modules/crash-handler';
  const subprocess = spawn(
    `${moduleDirectory}/crash-handler-process`,
    [workingDirectory, version, isDevEnv, cachePath, socketName],
    {
      detached: true,
      stdio: 'ignore',
    },
  );
  subprocess.on('error', error => console.warn('[crash-handler] Failed to start', error));
  subprocess.unref();
}

exports.startCrashHandler = startCrashHandler;
exports.registerProcess = registerProcess;
exports.unregisterProcess = unregisterProcess;
exports.terminateCrashHandler = terminateCrashHandler;
