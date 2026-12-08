export default class Anthropic { constructor() { this.messages = { create: async () => { throw new Error('Claude isn’t connected in the online demo.'); } }; } }
