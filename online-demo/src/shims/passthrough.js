// helmet, cors, cookie-parser and express-rate-limit do nothing inside the page.
const factory = () => (req, res, next) => next();
export const rateLimit = factory;
export default factory;
