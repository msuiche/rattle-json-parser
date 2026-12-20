#!/usr/bin/env node
'use strict';

// Malformed-response fixture for testing the decoder's trust boundary.
process.stdout.write(Buffer.from(process.env.RESPONSE_HEX || '', 'hex'));
