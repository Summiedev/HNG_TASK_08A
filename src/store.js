const path = require('path');
const EventStore = require('./services/eventStore');

const filePath = process.env.LOG_FILE || path.join(process.cwd(), 'events.log');
const store = new EventStore(filePath);

module.exports = store;
