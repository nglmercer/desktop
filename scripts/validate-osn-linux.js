#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-implicit-any-catch */

/**
 * Smoke-validates the Linux obs-studio-node package installed in node_modules.
 * This intentionally exercises the same IPC server startup path used by the
 * Desktop worker window, without launching the full Electron application.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function fail(message) {
  console.error(`OSN Linux validation failed: ${message}`);
  process.exit(1);
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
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

async function validateSources(report) {
  const pngPath = path.join(report.workDir, 'validation.png');
  fs.writeFileSync(
    pngPath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  );

  const cases = [
    ['color_source_v3', { width: 320, height: 180, color: 0xff00ff00 }],
    ['image_source', { file: pngPath }],
    ['text_ft2_source_v2', { text: 'Linux validation' }],
    [
      'browser_source',
      {
        url:
          'data:text/html,%3Chtml%3E%3Cbody%20style%3D%22margin%3A0%3Bbackground%3A%23ff0000%22%3E%3C%2Fbody%3E%3C%2Fhtml%3E',
        width: 320,
        height: 180,
        fps: 30,
        shutdown: false,
      },
    ],
  ];

  if (process.env.DISPLAY) {
    const x11InputType = report.inputTypes.includes('xshm_input') ? 'xshm_input' : 'xshm_input_v2';
    if (report.inputTypes.includes(x11InputType)) {
      cases.push([x11InputType, { screen: 0, show_cursor: true }]);
    }
  }

  const ffmpegVersion = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  const mediaPath = path.join(report.workDir, 'validation-media.mp4');
  if (!ffmpegVersion.error) {
    const mediaResult = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=30',
        '-t',
        '0.5',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-y',
        mediaPath,
      ],
      { encoding: 'utf8' },
    );
    if (mediaResult.status === 0) {
      cases.push(['ffmpeg_source', { local_file: mediaPath, looping: false }]);
    }
  }

  const sourceResults = {};
  const createdInputs = [];
  for (const [type, settings] of cases) {
    if (!report.inputTypes.includes(type)) {
      sourceResults[type] = { ok: false, error: 'input type is not registered' };
      continue;
    }

    const name = `validation-${type}`;
    try {
      const input = osn.InputFactory.create(type, name, settings);
      createdInputs.push(input);
      osn.Global.setOutputSource(0, input);
      await delay(300);
      const size = osn.getSourcesSize([name])[0];
      sourceResults[type] = {
        ok: !!size && size.width > 0 && size.height > 0,
        width: size && size.width,
        height: size && size.height,
      };
    } catch (e) {
      sourceResults[type] = { ok: false, error: e.message };
    }
  }

  report.sources = sourceResults;
  report.sourcesOk = Object.values(sourceResults).every(source => source.ok);
  return createdInputs;
}

async function validateFiltersAndTransitions(report) {
  const target = osn.InputFactory.create('color_source_v3', 'validation-filter-target', {
    width: 320,
    height: 180,
    color: 0xff0000ff,
  });

  const filterResults = {};
  for (const type of osn.FilterFactory.types()) {
    try {
      const filter = osn.FilterFactory.create(type, `validation-${type}`, {});
      target.addFilter(filter);
      filterResults[type] = { ok: true };
    } catch (e) {
      filterResults[type] = { ok: false, error: e.message };
    }
  }

  const transitionResults = {};
  for (const type of osn.TransitionFactory.types()) {
    try {
      osn.TransitionFactory.create(type, `validation-${type}`, {});
      transitionResults[type] = { ok: true };
    } catch (e) {
      transitionResults[type] = { ok: false, error: e.message };
    }
  }

  report.filters = filterResults;
  report.transitions = transitionResults;
  report.filtersOk = Object.values(filterResults).every(filter => filter.ok);
  report.transitionsOk = Object.values(transitionResults).every(transition => transition.ok);
}

async function validateRecording(report) {
  const recordingDir = path.join(report.workDir, 'recording');
  fs.mkdirSync(recordingDir, { recursive: true });

  const input = osn.InputFactory.create('color_source_v3', 'validation-recording-color', {
    width: 320,
    height: 180,
    color: 0xff00ff00,
  });
  osn.Global.setOutputSource(0, input);

  const recording = osn.SimpleRecordingFactory.create();
  recording.path = recordingDir;
  recording.fileFormat = 'osn-validation';
  recording.overwrite = true;
  recording.quality = 1;
  recording.videoEncoder = osn.VideoEncoderFactory.create('obs_x264', 'validation-x264', {
    rate_control: 'CRF',
    crf: 23,
  });
  recording.audioEncoder = osn.AudioEncoderFactory.create('ffmpeg_aac', 'validation-aac');
  recording.audioEncoder.bitrate = 128;
  recording.streaming = osn.SimpleStreamingFactory.create();
  recording.video = osn.VideoFactory.create();

  const videoSettings = {
    fpsNum: 30,
    fpsDen: 1,
    baseWidth: 320,
    baseHeight: 180,
    outputWidth: 320,
    outputHeight: 180,
    outputFormat: 1,
    colorspace: 2,
    range: 2,
    scaleType: 3,
    fpsType: 1,
  };
  recording.video.video = videoSettings;
  recording.video.legacySettings = videoSettings;

  recording.start();
  await delay(1200);
  recording.stop();
  await delay(2000);

  const outputFile = recording.lastFile();
  const outputStats = outputFile && fs.existsSync(outputFile) ? fs.statSync(outputFile) : null;
  let hasVideo = false;
  let hasAudio = false;
  const ffprobeAvailable = !spawnSync('ffprobe', ['-version'], { encoding: 'utf8' }).error;

  if (outputStats && outputStats.size > 0 && ffprobeAvailable) {
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', outputFile],
      { encoding: 'utf8' },
    );
    if (probe.status === 0) {
      const streams = JSON.parse(probe.stdout).streams || [];
      hasVideo = streams.some(stream => stream.codec_type === 'video');
      hasAudio = streams.some(stream => stream.codec_type === 'audio');
    }
  }

  report.recording = {
    ok: !!outputStats && outputStats.size > 0 && (!ffprobeAvailable || (hasVideo && hasAudio)),
    outputFile,
    bytes: outputStats ? outputStats.size : 0,
    hasVideo,
    hasAudio,
    streamCheckSkipped: !ffprobeAvailable,
  };

  osn.SimpleRecordingFactory.destroy(recording);
}


async function validateVaapiRecording(report, encoderType) {
  const resultKey = `vaapi:${encoderType}`;
  const recordingDir = path.join(report.workDir, 'vaapi-' + encoderType.replace(/[^a-z0-9]/gi, ''));
  fs.mkdirSync(recordingDir, { recursive: true });

  const input = osn.InputFactory.create('color_source_v3', `validation-${resultKey}-color`, {
    width: 320,
    height: 180,
    color: 0xff00ff00,
  });
  osn.Global.setOutputSource(0, input);

  const recording = osn.SimpleRecordingFactory.create();
  recording.path = recordingDir;
  recording.fileFormat = resultKey.replace(/[^a-z0-9-]/gi, '');
  recording.overwrite = true;
  recording.quality = 1;

  try {
    recording.videoEncoder = osn.VideoEncoderFactory.create(encoderType, `validation-${encoderType}`, {
      rate_control: 'CQP',
      qp: 23,
    });
  } catch (e) {
    report[resultKey] = { ok: false, error: `encoder creation failed: ${e.message}` };
    osn.SimpleRecordingFactory.destroy(recording);
    return;
  }

  recording.audioEncoder = osn.AudioEncoderFactory.create('ffmpeg_aac', `validation-${encoderType}-aac`);
  recording.audioEncoder.bitrate = 128;
  recording.streaming = osn.SimpleStreamingFactory.create();
  recording.video = osn.VideoFactory.create();

  const videoSettings = {
    fpsNum: 30,
    fpsDen: 1,
    baseWidth: 320,
    baseHeight: 180,
    outputWidth: 320,
    outputHeight: 180,
    outputFormat: 1,
    colorspace: 2,
    range: 2,
    scaleType: 3,
    fpsType: 1,
  };
  recording.video.video = videoSettings;
  recording.video.legacySettings = videoSettings;

  try {
    recording.start();
    await delay(1200);
    recording.stop();
    await delay(2000);
  } catch (e) {
    report[resultKey] = { ok: false, error: `recording failed: ${e.message}` };
    osn.SimpleRecordingFactory.destroy(recording);
    return;
  }

  const outputFile = recording.lastFile();
  const outputStats = outputFile && fs.existsSync(outputFile) ? fs.statSync(outputFile) : null;
  let hasVideo = false;
  const ffprobeAvailable = !spawnSync('ffprobe', ['-version'], { encoding: 'utf8' }).error;

  if (outputStats && outputStats.size > 0 && ffprobeAvailable) {
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', outputFile],
      { encoding: 'utf8' },
    );
    if (probe.status === 0) {
      const streams = JSON.parse(probe.stdout).streams || [];
      hasVideo = streams.some(stream => stream.codec_type === 'video');
    }
  }

  report[resultKey] = {
    ok: !!outputStats && outputStats.size > 0 && (!ffprobeAvailable || hasVideo),
    outputFile,
    bytes: outputStats ? outputStats.size : 0,
    hasVideo,
  };

  osn.SimpleRecordingFactory.destroy(recording);
}

async function validateVaapiEncoders(report) {
  // VAAPI hardware encoding is only available on Linux hosts with a working
  // libva driver. H.264 and HEVC are validated strictly when registered; AV1
  // encode requires RDNA3-class or newer hardware, so it is informational.
  const vaapiTypes = ['ffmpeg_vaapi', 'hevc_ffmpeg_vaapi', 'av1_ffmpeg_vaapi'].filter(type =>
    report.videoEncoderTypes.includes(type),
  );
  report.vaapiEncoders = vaapiTypes;

  for (const encoderType of vaapiTypes) {
    await validateVaapiRecording(report, encoderType);
  }

  const strictTypes = vaapiTypes.filter(type => type !== 'av1_ffmpeg_vaapi');
  report.vaapiOk = strictTypes.length > 0 && strictTypes.every(type => report[`vaapi:${type}`].ok);
}

async function validateReplayBuffer(report) {
  const replayDir = path.join(report.workDir, 'replay');
  fs.mkdirSync(replayDir, { recursive: true });

  const input = osn.InputFactory.create('color_source_v3', 'validation-replay-color', {
    width: 320,
    height: 180,
    color: 0xff0000ff,
  });
  osn.Global.setOutputSource(0, input);

  const recording = osn.SimpleRecordingFactory.create();
  recording.path = replayDir;
  recording.fileFormat = 'osn-replay-validation';
  recording.overwrite = true;
  recording.quality = 1;
  recording.videoEncoder = osn.VideoEncoderFactory.create('obs_x264', 'validation-replay-x264', {
    rate_control: 'CRF',
    crf: 23,
  });
  recording.audioEncoder = osn.AudioEncoderFactory.create('ffmpeg_aac', 'validation-replay-aac');
  recording.audioEncoder.bitrate = 128;
  recording.streaming = osn.SimpleStreamingFactory.create();
  recording.video = osn.VideoFactory.create();

  const videoSettings = {
    fpsNum: 30,
    fpsDen: 1,
    baseWidth: 320,
    baseHeight: 180,
    outputWidth: 320,
    outputHeight: 180,
    outputFormat: 1,
    colorspace: 2,
    range: 2,
    scaleType: 3,
    fpsType: 1,
  };
  recording.video.video = videoSettings;
  recording.video.legacySettings = videoSettings;

  const replayBuffer = osn.SimpleReplayBufferFactory.create();
  replayBuffer.duration = 3;
  replayBuffer.path = replayDir;
  replayBuffer.fileFormat = 'osn-replay-validation';
  replayBuffer.overwrite = true;
  replayBuffer.usesStream = false;
  replayBuffer.streaming = osn.SimpleStreamingFactory.create();
  replayBuffer.recording = recording;

  try {
    replayBuffer.start();
    await delay(1200);
    replayBuffer.save();
    await delay(1500);
    replayBuffer.stop();
    await delay(500);
  } catch (e) {
    report.replayBuffer = { ok: false, error: e.message };
    return;
  }

  const files = fs
    .readdirSync(replayDir)
    .map(file => ({ file, bytes: fs.statSync(path.join(replayDir, file)).size }))
    .filter(file => file.bytes > 0);
  report.replayBuffer = { ok: files.length > 0, files };

  osn.SimpleReplayBufferFactory.destroy(replayBuffer);
  osn.SimpleRecordingFactory.destroy(recording);
}

async function main() {
  const appDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'slobs-osn-validation-'));
  const appData = path.join(appDataPath, 'slobs-client');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slobs-osn-work-'));
  fs.mkdirSync(appData, { recursive: true });

  const pipeName = `slobs-osn-validation-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  let connected = false;
  let result;
  let validationError;

  try {
    const hostResult = osn.NodeObs.IPC.host(pipeName);
    if (hostResult !== 0) {
      throw new Error(`IPC host returned ${hostResult}`);
    }
    connected = true;

    osn.NodeObs.SetWorkingDirectory(packageRoot);
    const initResult = osn.NodeObs.OBS_API_initAPI({
      language: 'en-US',
      appDataPath: appData,
      version: process.env.SLOBS_VERSION || '0.0.0-dev',
      crashServerUrl: process.env.SLOBS_OSN_CRASH_SERVER_URL || '',
    });

    if (initResult !== 0) {
      throw new Error(`OBS_API_initAPI returned ${initResult}`);
    }

    const inputTypes = osn.InputFactory.types();
    const videoEncoderTypes = osn.VideoEncoderFactory.types();
    const allModuleFailures = osn.NodeObs.OBS_API_getModuleLoadFailures
      ? osn.NodeObs.OBS_API_getModuleLoadFailures()
      : [];
    // decklink is optional hardware support and cannot initialize without the
    // proprietary Blackmagic driver library. libvk_swiftshader is a CEF runtime
    // dependency, not an OBS plugin; libobs already excludes the other CEF
    // runtime libraries but does not know this newer filename.
    const nonPluginRuntimeModules = ['decklink', 'libvk_swiftshader'];
    const moduleFailures = allModuleFailures.filter(
      failure => !nonPluginRuntimeModules.includes(failure.module),
    );
    const optionalModuleFailures = allModuleFailures.filter(failure =>
      nonPluginRuntimeModules.includes(failure.module),
    );

    const requiredInputTypes = [
      'alsa_input_capture',
      'browser_source',
      'pulse_input_capture',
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
      inputTypes,
      videoEncoderTypes,
      virtualCameraInstalled:
        osn.NodeObs.OBS_service_isVirtualCamPluginInstalled &&
        osn.NodeObs.OBS_service_isVirtualCamPluginInstalled() === 2,
      moduleFailures,
      optionalModuleFailures,
      missingInputTypes,
      hasX11Capture,
      hasScreenCapture,
      pipeWireCaptureTypes,
      missingEncoderTypes,
      workDir,
    };

    const video = osn.VideoFactory.create();
    const videoSettings = {
      fpsNum: 30,
      fpsDen: 1,
      baseWidth: 320,
      baseHeight: 180,
      outputWidth: 320,
      outputHeight: 180,
      outputFormat: 1,
      colorspace: 2,
      range: 2,
      scaleType: 3,
      fpsType: 1,
    };
    video.video = videoSettings;
    video.legacySettings = videoSettings;

    await validateSources(result);
    await validateFiltersAndTransitions(result);
    if (missingEncoderTypes.length === 0) {
      await validateRecording(result);
      await validateReplayBuffer(result);
      await validateVaapiEncoders(result);
    }

    result.ok =
      missingInputTypes.length === 0 &&
      hasScreenCapture &&
      missingEncoderTypes.length === 0 &&
      moduleFailures.length === 0 &&
      result.sourcesOk &&
      result.filtersOk &&
      result.transitionsOk &&
      (!result.recording || result.recording.ok) &&
      (!result.replayBuffer || result.replayBuffer.ok) &&
      // When VAAPI hardware encoders are registered, H.264/HEVC recording
      // must pass; hosts without VAAPI skip this gate entirely.
      (!result.vaapiEncoders ||
        result.vaapiEncoders.filter(type => type !== 'av1_ffmpeg_vaapi').length === 0 ||
        result.vaapiOk);
    delete result.workDir;
  } catch (e) {
    validationError = e;
  } finally {
    if (connected) {
      try {
        osn.NodeObs.OBS_API_destroyOBS_API();
      } catch (e) {
        console.warn(`Warning: OBS destroy failed: ${e}`);
      }
      try {
        osn.NodeObs.IPC.disconnect();
      } catch (e) {
        console.warn(`Warning: IPC disconnect failed: ${e}`);
      }
    }
    fs.rmSync(appDataPath, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  if (validationError) {
    throw validationError;
  }

  console.log(JSON.stringify(result, null, 2));

  if (!result.ok) {
    process.exit(1);
  }
}

main().catch(e => fail(e && e.stack ? e.stack : String(e)));
