// Teacher approval, an optional rule card: the tools listed on it wait until the
// teacher says "yes" or "no" (in the panel or the game chat). Nothing needs it by default.

export const RISKY_TOOLS = new Set();

export class ApprovalGate {
  constructor({ teacher, timeoutMs = 60_000 } = {}) {
    this.teacher = teacher;
    this.timeoutMs = timeoutMs;
    this.pending = null;
  }

  // risky: the tools that need approval (from the agent's rule card), default RISKY_TOOLS.
  needsApproval(toolName, requester, risky) {
    if (!(risky ? risky.includes(toolName) : RISKY_TOOLS.has(toolName))) return false;
    if (!this.teacher) return false; // no teacher configured: free play
    return requester !== this.teacher;
  }

  // Returns a promise that resolves to true (approved) or false (refused or timed out).
  request(description) {
    if (this.pending) this.pending.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending?.resolve === done) this.pending = null;
        resolve(false);
      }, this.timeoutMs);
      const done = (ok) => {
        clearTimeout(timer);
        this.pending = null;
        resolve(ok);
      };
      this.pending = { description, resolve: done };
    });
  }

  // Answer from the teacher's web panel.
  answer(ok) {
    if (!this.pending) return false;
    this.pending.resolve(ok);
    return true;
  }

  // Called for every chat line. Returns true if the line was an approval answer.
  handleChat(username, text) {
    if (!this.pending || username !== this.teacher) return false;
    const answer = text.trim().toLowerCase();
    if (["yes", "y", "ok", "oui"].includes(answer)) {
      this.pending.resolve(true);
      return true;
    }
    if (["no", "n", "non"].includes(answer)) {
      this.pending.resolve(false);
      return true;
    }
    return false;
  }
}
