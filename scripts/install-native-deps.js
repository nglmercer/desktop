const sh = require('shelljs');
const colors = require('colors/safe');
const fs = require('fs');
const path = require('path');
const stream = require('stream');

const projectRoot = process.cwd();
const node_modules = path.join(projectRoot, 'node_modules');

const fetch = require('node-fetch');

function log_info(msg) {
  sh.echo(colors.magenta(msg));
}

function log_error(msg) {
  sh.echo(colors.red(`ERROR: ${msg}`));
}

function executeCmd(cmd, options = {}) {
  // Default is to exit on failure
  if (options.exit == null) options.exit = true;

  const result = options.silent ? sh.exec(cmd, { silent: true }) : sh.exec(cmd);

  if (result.code !== 0) {
    log_error(`Command Failed >>> ${cmd}`);
    if (options.exit) {
      sh.exit(1);
    } else {
      throw new Error(`Failed to execute command: ${cmd}`);
    }
  }

  return result.stdout;
}

function shellQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function downloadFile(srcUrl, dstPath) {
  const tmpPath = `${dstPath}.tmp`;
  return new Promise((resolve, reject) => {
    fetch(srcUrl)
      .then(response => {
        if (response.ok) return response;
        log_error(`Got ${response.status} response from ${srcUrl}`);
        return Promise.reject(response);
      })
      .then(({ body }) => {
        const fileStream = fs.createWriteStream(tmpPath);
        stream.pipeline(body, fileStream, e => {
          if (e) {
            log_error(`Error downloading ${srcUrl}`, e);
            reject(e);
          } else {
            fs.rename(tmpPath, dstPath, e => {
              if (e) {
                reject(e);
                return;
              }
              log_info(`Successfully downloaded ${srcUrl}`);
              resolve();
            });
          }
        });
      })
      .catch(e => reject(e));
  });
}

function writeLinuxFallbackModule(moduleName, contents) {
  const modulePath = path.join(node_modules, moduleName);
  if (!fs.existsSync(path.join(modulePath, 'package.json'))) return;
  const mainPath = path.join(modulePath, 'main.js');
  const hasNativeBinary = fs.readdirSync(modulePath).some(file => file.endsWith('.node'));
  if (!hasNativeBinary) {
    log_info(`Installing Linux JavaScript fallback for ${moduleName}`);
    fs.writeFileSync(mainPath, contents);
  }
}

function installLinuxFontFallbacks() {
  writeLinuxFallbackModule(
    'font-manager',
    `const cp = require('child_process');
exports.getAvailableFonts = function getAvailableFonts(callback) {
  cp.exec('fc-list --format "%{family}|%{style}|%{file}|%{weight}|%{slant}|%{spacing}\\n"', (error, stdout) => {
    if (error) return callback([]);
    const fonts = stdout.split('\\n').filter(Boolean).map(line => {
      const [family, style, file, weight, slant, spacing] = line.split('|');
      return {
        path: file || '', postscriptName: (family || '').replace(/\\s/g, ''),
        family: family || 'Unknown', style: style || 'Regular', weight: Number(weight) >= 200 ? 700 : 400,
        width: 5, italic: slant === '100', oblique: false, monospace: spacing === '100',
      };
    });
    callback(fonts);
  });
};
exports.findFont = function findFont(descriptor, callback) { callback(null); };
exports.findFonts = function findFonts(descriptor, callback) { callback([]); };
exports.substituteFont = function substituteFont(postscriptName, text, callback) { callback(null); };
`,
  );
  writeLinuxFallbackModule(
    'node-fontinfo',
    `const cp = require('child_process');
exports.getFontInfo = function getFontInfo(fontPath) {
  try {
    const out = cp.execFileSync('fc-scan', ['--format', '%{family}\\n%{slant}\\n%{weight}', fontPath], { encoding: 'utf8' });
    const [family, slant, weight] = out.split('\\n');
    return { family_name: family || 'Unknown', italic: slant === '100', bold: Number(weight) >= 200 };
  } catch (e) {
    return null;
  }
};
`,
  );
}

function installLinuxCrashHandler() {
  const modulePath = path.join(node_modules, 'crash-handler');
  if (!fs.existsSync(path.join(modulePath, 'package.json'))) return;

  const sourcePath = path.join(
    projectRoot,
    'scripts',
    'linux-crash-handler',
    'crash-handler-process.cpp',
  );
  const binaryPath = path.join(modulePath, 'crash-handler-process');
  log_info('Building Linux crash-handler-process');
  executeCmd(
    `g++ -std=c++17 -O2 -Wall -Wextra -Werror ${shellQuote(sourcePath)} -o ${shellQuote(
      binaryPath,
    )}`,
  );

  const wrapperPath = path.join(projectRoot, 'scripts', 'linux-crash-handler', 'main.js');
  fs.copyFileSync(wrapperPath, path.join(modulePath, 'main.js'));
}

async function installLinuxObsStudioNode() {
  const archive = process.env.SLOBS_OSN_LINUX_ARCHIVE;
  if (!archive) {
    log_info(
      'SLOBS_OSN_LINUX_ARCHIVE is not set; leaving the obs-studio-node placeholder package unchanged.',
    );
    return;
  }

  const fileName = path.basename(archive);
  const filePath = path.join(process.cwd(), fileName);

  if (/^http:\/\//.test(archive)) {
    throw new Error('SLOBS_OSN_LINUX_ARCHIVE must use HTTPS, not plain HTTP');
  }

  if (/^https:\/\//.test(archive)) {
    log_info(`Downloading ${fileName}`);
    await downloadFile(archive, filePath);
  } else {
    fs.copyFileSync(path.resolve(projectRoot, archive), filePath);
  }

  sh.rm('-rf', path.join(node_modules, 'obs-studio-node'));
  log_info(`Installing ${fileName}`);
  executeCmd(`tar -xzvf ${shellQuote(fileName)}`, { silent: true });
  sh.rm(fileName);

  if (!fs.existsSync(path.join(node_modules, 'obs-studio-node', 'package.json'))) {
    throw new Error(`${archive} did not contain an obs-studio-node package`);
  }
}

async function runScript() {
  colors.blue('----Streamlabs Desktop native dependecies installation----');

  try {
    const jsonData = fs.readFileSync('./scripts/repositories.json');
    const root = JSON.parse(jsonData.toString());
    const dependecies = root.root;
    let os = '';
    let arch = '';

    if (process.platform === 'win32') {
      os = 'win64';
    } else if (process.platform === 'darwin') {
      os = 'osx';
      if (process.env.npm_config_arch == 'arm64' || process.env.ARCH == 'arm64') {
        arch = '-arm64';
      } else if (process.env.npm_config_arch == 'x64' || process.env.ARCH == 'x86_64') {
        arch = '-x86_64';
      } else if (process.arch == 'arm64') {
        arch = '-arm64';
      } else if (process.arch == 'x64') {
        arch = '-x86_64';
      } else {
        throw 'CPU architecture not supported.';
      }
    } else if (process.platform === 'linux') {
      if (process.arch !== 'x64') {
        throw 'CPU architecture not supported.';
      }
      os = 'linux64';
    } else {
      throw 'Platform not supported.';
    }

    sh.cd(node_modules);

    const promises = dependecies
      .filter(dependency => dependency[os])
      .map(async dependency => {
        const file = path.join(process.cwd(), dependency['name'], 'package.json');
        const jsonData = fs.readFileSync(file);
        const root = JSON.parse(jsonData.toString());
        const currentVersion = root['version'];
        let moduleVersion = '';

        if (os === 'osx' && dependency['mac_version']) {
          moduleVersion = dependency['mac_version'];
        } else {
          moduleVersion = dependency['version'];
        }

        if (currentVersion == dependency['version']) {
          return;
        }

        sh.rm('-rf', path.join(node_modules, dependency['name']));

        let fileName = dependency['archive'];
        fileName = fileName.replace('[VERSION]', moduleVersion);
        fileName = fileName.replace('[OS]', os);
        fileName = fileName.replace('[ARCH]', arch);

        const url = dependency['url'] + fileName;
        const filePath = path.join(process.cwd(), fileName);

        log_info('Downloading ' + fileName);
        await downloadFile(url, filePath);
        log_info('Installing ' + fileName);
        executeCmd('tar -xzvf ' + fileName, { silent: true });
        sh.rm(fileName);
      });
    await Promise.all(promises);

    if (os === 'linux64') {
      installLinuxFontFallbacks();
      installLinuxCrashHandler();
      await installLinuxObsStudioNode();
    }

    if (process.platform === 'win32') {
      sh.cd('../scripts');
    }
  } catch (error) {
    log_error(
      'An error occured preventing the script from installing successfully all required native dependencies.',
    );
    log_error(error);
    sh.exit(1);
  }
}

runScript().then(() => {
  sh.exit(0);
});
