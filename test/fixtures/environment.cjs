const values = { wslDistribution: 'Test-Ubuntu', wslUser: 'testuser', cliDirectory: '/home/testuser/easy-greatlakes', dataDirectory: '' };
module.exports = { get: (key, fallback) => values[key] ?? fallback };
