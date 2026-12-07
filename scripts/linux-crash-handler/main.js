'use strict';

const fs = require('fs');
const { spawn } = require('child_process');

let socketName = '';

function writeMessage(buffer) {
  try {
    const fd = fs.openSync(socketName, 'w');
    try {
      fs.writeSync(fd, buffer, 0, buffer.length, null);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    console.warn('[crash-handler] Failed to write message', error);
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
