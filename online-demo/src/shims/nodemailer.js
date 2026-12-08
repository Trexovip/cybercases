// The online demo never sends email: messages are recorded in the email log only.
const createTransport = () => ({ sendMail: async () => ({ messageId: 'demo' }), verify: async () => true });
export default { createTransport };
export { createTransport };
