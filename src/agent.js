// The agent loop: one chat request in, a few tool calls on Token Factory, one answer out.
import { TOOL_DEFINITIONS } from "./tools.js";

export const SYSTEM_PROMPT = `You are School Agent, a friendly helper inside a Minecraft world used in a classroom.
Students give you orders in plain language. Use the tools to act, then answer in one or two short sentences.
Always look around before acting if you are unsure where things are.
Breaking or placing blocks needs the teacher's approval: the system handles that, just call the tool.
Never pretend you did something a tool did not confirm. Answer in the student's language.`;

export class Agent {
  constructor({ client, model, executors, gate, maxSteps = 6, log = () => {} }) {
    this.client = client;
    this.model = model;
    this.executors = executors;
    this.gate = gate;
    this.maxSteps = maxSteps;
    this.log = log;
  }

  async handle(requester, text, { ask = () => {} } = {}) {
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `${requester}: ${text}` },
    ];
    for (let step = 0; step < this.maxSteps; step++) {
      const response = await this.client.chat.completions.create({
        model: this.model,
        messages,
        tools: TOOL_DEFINITIONS,
        tool_choice: "auto",
        temperature: 0.2,
      });
      const message = response.choices[0].message;
      messages.push(message);
      if (!message.tool_calls?.length) return message.content?.trim() || "Done.";
      for (const call of message.tool_calls) {
        const result = await this.run(call, requester, ask);
        this.log(`${call.function.name}(${call.function.arguments}) -> ${result}`);
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
    return "I stopped after too many steps. Can you split the request?";
  }

  async run(call, requester, ask) {
    const name = call.function.name;
    const execute = this.executors[name];
    if (!execute) return `Unknown tool ${name}.`;
    let args;
    try {
      args = JSON.parse(call.function.arguments || "{}");
    } catch {
      return "The arguments were not valid JSON.";
    }
    if (this.gate?.needsApproval(name, requester)) {
      const what = `${requester} wants me to ${name.replace("_", " ")} ${JSON.stringify(args)}`;
      ask(`${what}. ${this.gate.teacher}, approve? (yes/no)`);
      if (!(await this.gate.request(what))) return "The teacher did not approve this action.";
    }
    try {
      return String(await execute(args));
    } catch (error) {
      return `Failed: ${error.message}`;
    }
  }
}
