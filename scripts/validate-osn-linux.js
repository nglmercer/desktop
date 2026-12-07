#!/usr/bin/env node

/**
 * Smoke-validates the Linux obs-studio-node package installed in node_modules.
 * This intentionally exercises the same IPC server startup path used by the
 * Desktop worker window, without launching the full Electron application.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function fail(message) {
  console.error(`OSN Linux validation failed: ${message}`);
  process.exit(1);
}

if (process.platform !== 'linux') {
  fail('this validation script is intended to run on Linux');
}

let osn;
try {
  osn = require('obs-studio-node');
} catch (e) {
  fail(`unable to load obs-studio-node: ${e && e.stack ? e.stack : e}`);
}

const packageRoot = path.dirname(require.resolve('obs-studio-node'));
const serverPath = path.join(packageRoot, 'bin', 'obs64');
const requiredPaths = [
  serverPath,
  path.join(packageRoot, 'obs_studio_client.node'),
  path.join(packageRoot, 'lib', 'libobs.so.30'),
  path.join(packageRoot, 'lib', 'libobs-opengl.so.30'),
  path.join(packageRoot, 'obs-plugins'),
  path.join(packageRoot, 'data', 'libobs'),
  path.join(packageRoot, 'data', 'obs-plugins'),
];

for (const requiredPath of requiredPaths) {
  if (!fs.existsSync(requiredPath)) {
    fail(`required package path is missing: ${requiredPath}`);
  }
}

const appDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'slobs-osn-validation-'));
const appData = path.join(appDataPath, 'slobs-client');
fs.mkdirSync(appData, { recursive: true });

const pipeName = `slobs-osn-validation-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
let connected = false;
let result;

try {
  const hostResult = osn.NodeObs.IPC.host(pipeName);
  if (hostResult !== 0) {
    fail(`IPC host returned ${hostResult}`);
  }
  connected = true;

  osn.NodeObs.SetWorkingDirectory(packageRoot);
  const initResult = osn.NodeObs.OBS_API_initAPI({
    language: 'en-US',
    appDataPath: appData,
    version: process.env.SLOBS_VERSION || '0.0.0-dev',
    crashServerUrl: '',
  });

  if (initResult !== 0) {
    fail(`OBS_API_initAPI returned ${initResult}`);
  }

  const inputTypes = osn.InputFactory.types();
  const videoEncoderTypes = osn.VideoEncoderFactory.types();
  const allModuleFailures = osn.NodeObs.OBS_API_getModuleLoadFailures
    ? osn.NodeObs.OBS_API_getModuleLoadFailures()
    : [];
  // decklink is optional hardware support and cannot initialize without the
  // proprietary Blackmagic driver library, so it is not a baseline failure.
  const moduleFailures = allModuleFailures.filter(failure => failure.module !== 'decklink');
  const optionalModuleFailures = allModuleFailures.filter(failure => failure.module === 'decklink');

  const requiredInputTypes = [
    'alsa_input_capture', 'pulse_input_capture',
    'pulse_output_capture',
    'v4l2_input',
  ];
  const missingInputTypes = requiredInputTypes.filter(type => !inputTypes.includes(type));
  const hasX11Capture = inputTypes.includes('xshm_input') || inputTypes.includes('xshm_input_v2');
  const pipeWireCaptureTypes = [
    'pipewire-screen-capture-source',
    'pipewire-desktop-capture-source',
    'pipewire-window-capture-source',
  ].filter(type => inputTypes.includes(type));
  const missingEncoderTypes = ['obs_x264'].filter(type => !videoEncoderTypes.includes(type));
  const hasScreenCapture = hasX11Capture || pipeWireCaptureTypes.length > 0;

  result = {
    ok:
      missingInputTypes.length === 0 &&
      hasScreenCapture &&
      missingEncoderTypes.length === 0 &&
      moduleFailures.length === 0,
    inputTypes,
    videoEncoderTypes,
    moduleFailures,
    optionalModuleFailures,
    missingInputTypes,
    hasX11Capture,
    hasScreenCapture,
    pipeWireCaptureTypes,
    missingEncoderTypes,
  };
} catch (e) {
  fail(e && e.stack ? e.stack : String(e));
} finally {
  if (connected) {
    try {
      osn.NodeObs.IPC.disconnect();
    } catch (e) {
      console.warn(`Warning: IPC disconnect failed: ${e}`);
    }
  }
  fs.rmSync(appDataPath, { recursive: true, force: true });
}

console.log(JSON.stringify(result, null, 2));

if (!result.ok) {
  process.exit(1);
}
