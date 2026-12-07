// Linux crash-handler process for Streamlabs Desktop.
//
// The Windows/macOS crash-handler is a separate native project. This compact
// Linux implementation preserves the IPC contract used by Desktop and obs64:
// fixed-size messages written to a FIFO owned by the current user. It watches
// registered processes, terminates the process group consistently after a
// crash, and writes diagnostics to crash-handler.log.

#include <sys/types.h>
#include <sys/stat.h>
#include <sys/poll.h>
#include <fcntl.h>
#include <signal.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

namespace {

constexpr uint8_t ActionRegister = 0;
constexpr uint8_t ActionUnregister = 1;
constexpr uint8_t ActionOutputState = 6;

struct WatchedProcess {
  pid_t pid = 0;
  bool critical = false;
};

std::ofstream logFile;
std::vector<WatchedProcess> processes;
std::vector<uint8_t> pending;
std::string socketPath;
std::string exitSocketPath;
std::string legacyExitSocketPath = "/tmp/exit-slobs-crash-handler";
bool outputActive = false;
bool shutdownRequested = false;

void logLine(const std::string &message) {
  if (logFile.is_open()) {
    logFile << message << std::endl;
  }
}

uint32_t readU32(const uint8_t *data) {
  return static_cast<uint32_t>(data[0]) | (static_cast<uint32_t>(data[1]) << 8) |
         (static_cast<uint32_t>(data[2]) << 16) | (static_cast<uint32_t>(data[3]) << 24);
}

std::string baseName(const std::string &path) {
  const size_t slash = path.find_last_of('/');
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

bool processExists(pid_t pid) {
  if (pid <= 0) return false;
  if (kill(pid, 0) != 0) return errno == EPERM;

  // kill(pid, 0) still succeeds for zombies. Treat a zombie as dead so a
  // crashed obs64 is handled even while its launcher has not reaped it yet.
  std::ifstream status("/proc/" + std::to_string(pid) + "/status");
  std::string line;
  while (std::getline(status, line)) {
    if (line.rfind("State:", 0) == 0) return line.find('Z') == std::string::npos;
  }
  return true;
}

void terminateProcess(pid_t pid) {
  if (!processExists(pid)) return;
  kill(pid, SIGTERM);
}

void terminateProcesses(bool includeCritical) {
  for (const auto &process : processes) {
    if (includeCritical || !process.critical) terminateProcess(process.pid);
  }

  // obs64 handles SIGTERM as a graceful shutdown request on Linux and may
  // need more time than UI processes to stop outputs and finalize recordings.
  const auto grace = includeCritical ? std::chrono::milliseconds(2000) : std::chrono::milliseconds(750);
  std::this_thread::sleep_for(grace);
  for (const auto &process : processes) {
    if ((includeCritical || !process.critical) && processExists(process.pid)) kill(process.pid, SIGKILL);
  }
}

void writeExitMessage(bool crashed) {
  const uint8_t value = crashed ? 1 : 0;
  const std::string paths[] = {exitSocketPath, legacyExitSocketPath};

  for (const auto &path : paths) {
    if (path.empty()) continue;
    const int fd = open(path.c_str(), O_WRONLY | O_NONBLOCK);
    if (fd < 0) continue;
    const ssize_t written = write(fd, &value, sizeof(value));
    (void)written;
    close(fd);
  }
}

void eraseProcess(pid_t pid) {
  processes.erase(std::remove_if(processes.begin(), processes.end(), [pid](const WatchedProcess &process) {
                    return process.pid == pid;
                  }),
                  processes.end());
}

void handleRegister(const uint8_t *data) {
  WatchedProcess process;
  process.critical = data[0] != 0;
  process.pid = static_cast<pid_t>(readU32(data + 1));

  const auto existing = std::find_if(processes.begin(), processes.end(), [&](const WatchedProcess &candidate) {
    return candidate.pid == process.pid;
  });
  if (existing == processes.end()) {
    processes.push_back(process);
  } else {
    existing->critical = process.critical;
  }

  logLine("register process pid " + std::to_string(process.pid) + " critical " +
          (process.critical ? "true" : "false"));
}

void handleUnregister(const uint8_t *data) {
  const pid_t pid = static_cast<pid_t>(readU32(data));
  const auto it = std::find_if(processes.begin(), processes.end(), [&](const WatchedProcess &process) {
    return process.pid == pid;
  });
  if (it == processes.end()) return;

  const bool wasCritical = it->critical;
  logLine("unregister process pid " + std::to_string(pid) + " critical " + (wasCritical ? "true" : "false"));
  eraseProcess(pid);

  if (wasCritical) {
    writeExitMessage(false);
    shutdownRequested = true;
  }
}

size_t messageLength(uint8_t action) {
  switch (action) {
    case ActionRegister:
      return 6; // action + critical byte + uint32 pid
    case ActionUnregister:
      return 5; // action + uint32 pid
    case ActionOutputState:
      return 6; // action + uint32 pid + state byte
    default:
      return 1; // drop unknown one-byte actions rather than deadlock the stream
  }
}

void consumeMessages() {
  for (;;) {
    if (pending.empty()) return;
    const uint8_t action = pending[0];
    const size_t needed = messageLength(action);
    if (pending.size() < needed) return;

    if (action == ActionRegister) {
      handleRegister(pending.data() + 1);
    } else if (action == ActionUnregister) {
      handleUnregister(pending.data() + 1);
    } else if (action == ActionOutputState) {
      outputActive = pending[5] != 0;
    }

    pending.erase(pending.begin(), pending.begin() + static_cast<std::ptrdiff_t>(needed));
  }
}

void reapCrash(bool criticalCrash, pid_t pid) {
  logLine(std::string("process died pid ") + std::to_string(pid) + " critical " +
          (criticalCrash ? "true" : "false") + " outputActive " + (outputActive ? "true" : "false"));

  if (criticalCrash) {
    terminateProcesses(true);
  } else {
    // Linux does not have the upstream terminate dialog or orphan
    // acknowledgement pipe yet. POSIX FIFO IPC also cannot detect an abrupt
    // client disconnect, so keeping the critical obs64 process alive after UI
    // death strands it under PID 1. Terminate the whole registered process set.
    terminateProcesses(true);
    writeExitMessage(true);
  }
}

} // namespace

int main(int argc, char **argv) {
  const std::string cachePath = argc >= 5 ? argv[4] : "";
  socketPath = argc >= 6 ? argv[5] : "/tmp/slobs-crash-handler";
  exitSocketPath = "/tmp/exit-" + baseName(socketPath);

  if (!cachePath.empty()) {
    logFile.open(cachePath + "/crash-handler.log", std::ios::out | std::ios::trunc);
  }
  logLine("=== Started Linux CrashHandler ===");

  unlink(socketPath.c_str());
  if (mkfifo(socketPath.c_str(), S_IRUSR | S_IWUSR) != 0) {
    logLine(std::string("failed to create FIFO: ") + strerror(errno));
    return 1;
  }

  const int fd = open(socketPath.c_str(), O_RDONLY | O_NONBLOCK);
  if (fd < 0) {
    logLine(std::string("failed to open FIFO: ") + strerror(errno));
    unlink(socketPath.c_str());
    return 1;
  }

  // Keep a write end open in this process. Otherwise the last external writer
  // closing the FIFO leaves the read end in permanent POLLHUP and the monitor
  // spins without ever blocking in poll().
  const int keepAliveFd = open(socketPath.c_str(), O_WRONLY | O_NONBLOCK);
  if (keepAliveFd < 0) {
    logLine(std::string("failed to keep FIFO open: ") + strerror(errno));
    close(fd);
    unlink(socketPath.c_str());
    return 1;
  }

  bool crashed = false;
  bool criticalCrash = false;
  pid_t crashedPid = 0;

  while (!shutdownRequested && !crashed) {
    pollfd descriptor{};
    descriptor.fd = fd;
    descriptor.events = POLLIN;
    const int pollResult = poll(&descriptor, 1, 100);
    if (pollResult > 0 && (descriptor.revents & POLLIN)) {
      uint8_t buffer[4096];
      const ssize_t bytes = read(fd, buffer, sizeof(buffer));
      if (bytes > 0) {
        pending.insert(pending.end(), buffer, buffer + bytes);
        consumeMessages();
      }
    }

    for (const auto &process : processes) {
      const bool missing = !processExists(process.pid);
      if (missing) {
        crashed = true;
        criticalCrash = process.critical;
        crashedPid = process.pid;
        break;
      }
    }
  }

  close(keepAliveFd);
  close(fd);
  unlink(socketPath.c_str());

  if (crashed) reapCrash(criticalCrash, crashedPid);
  logLine("=== Terminating Linux CrashHandler ===");
  return crashed ? 2 : 0;
}
