// ABOUTME: Cross-client interop vectors shared with divine-mobile (coordination doc Section 6)
// ABOUTME: Synthetic keys and proofs only; both clients assert the same values

export const NOSTR_PRIVKEY = '11'.repeat(32);
export const NOSTR_PUBKEY = '4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa';
export const SENDER_PRIVKEY = '22'.repeat(32);
export const SENDER_PUBKEY = '466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27';

export const WALLET_PRIVKEY_EVEN = `${'00'.repeat(31)}01`;
export const WALLET_XONLY_EVEN = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
export const WALLET_PRIVKEY_ODD = `${'00'.repeat(31)}06`;
export const WALLET_XONLY_ODD = 'fff97bd5755eeea420453a14355235d382f6472f8568a18b2f057a1460297556';
export const WALLET_PRIVKEY_ODD_NEGATED = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd036413b';

export const MINT_1 = 'https://mint-1.example.com';
export const MINT_2 = 'https://mint-2.example.com';

// Vector 1
export const V1_PLAINTEXT = `[["privkey","${WALLET_PRIVKEY_ODD}"],["mint","${MINT_1}"],["mint","${MINT_2}"]]`;
export const V1_NONCE = 'aa'.repeat(32);
export const V1_CIPHERTEXT = 'AqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqYBDlot14V6eQtVeq5yMqT+tZLsCMGa+QZWhqQkQefmtc/UgOBUPg93rLe4Adq6PtIfrHNiUZRdHLYZs3WGzq3qAN999Y4M4+S98pjPOah7Pqfex/e+zGLKQr6LtOFNsGwwwjedU8q6K31Np/1Om+w3wCkjVIcuWMFZB61TEc0pNhnGb3RR9KSoLj0hs8jFI5m8e9lsMVkJpVmcsDeUcvxvCRa7PMnH2mMUyAkWLnoRO3//gYZwH/STmWkCrUWue296c=';

// Vector 2 (the C values are curve points, not mint signatures)
export const V2_KEYSET_ID = '009a1f293253e41e';
export const V2_PROOFS = [
  { id: V2_KEYSET_ID, amount: 8, secret: '407915bc212be61a77e3e6d2aeb4c727980bda51cd06a6afc29e2861768a7837', C: '02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea' },
  { id: V2_KEYSET_ID, amount: 16, secret: 'fe15109314e61d7756b0f8ee0f23a624acaa3f4e042f61433c728c7057b931be', C: '029e8e5050b890a7d6c0968db16bc1d5d5fa040ea1de284f6ec69d61299f671059' },
];
export const V2_DEL = 'aa'.repeat(32);
export const V2_PLAINTEXT = `{"mint":"${MINT_1}","unit":"sat","proofs":[{"id":"009a1f293253e41e","amount":8,"secret":"407915bc212be61a77e3e6d2aeb4c727980bda51cd06a6afc29e2861768a7837","C":"02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea"},{"id":"009a1f293253e41e","amount":16,"secret":"fe15109314e61d7756b0f8ee0f23a624acaa3f4e042f61433c728c7057b931be","C":"029e8e5050b890a7d6c0968db16bc1d5d5fa040ea1de284f6ec69d61299f671059"}],"del":["${V2_DEL}"]}`;
export const V2_NONCE = 'bb'.repeat(32);
export const V2_CIPHERTEXT = 'Aru7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7WQPoBFj4VyUCTcJnddBzB2uOxUh2Zz5xMWmlgwqz2u7Tsc5CX5HwzX+24YZy0eE3Bt+u8CluFNOPakYLd48ZS5X3Qdh8tyJBTi4e3xa0xrAOiNAjjqhVr2zGcA6AyAYUqSSNAMkNAEMDljjRtsyJHOvDwp/vp/o4d525vNGCVA5xAggroKHlbg3W5SFdwc0wfPLyOMAOCfBf4vSI6eSBwgFk7tlKBQ/JGmezQBkqJrzlcrEmTZ2S+J6lAPxI1UrmsftbEBZDSbjG12VMKKIfotvwD3s4hwE5Qn4PT5xw7agsO4YjyPCBjMM9pCDErQGh751LWiQpt7lBcmwhT5LHxRxGvCzTGNXvpICSokAC1eboMto/QI14I1lItoKXMHbnilcOIhkWiCFozZ8q/n2dzKM3BzC5m3HEDpyXfTz6PxprcqJLlLFLN6o2klgsa2Z/4/Y36RA7YmVseE8mBy7KhGSRrp0jU1ABy5YkXCc1juO51rPv+YVftWPFeJXGqGaCw2eChd45A6HXtk0ijHEAF87DznBR+yuVsVRk7mXnwt6czR21uyNQTBrnS6v2nT1mEavbVRv4f9Y1JfCXLSKWFetRGrG2bK6ysxdXiUBovhsUi8MVbofLy89kPUSPph6Khn+pkpve+Rx4XgL4qj0Y6j2WmtA8gqzvzve3dXU2FYf1iWhzvRjdclvZp5jxZ2GWfkHccl48lsLyv9U9/+IwMB0w';

// Vector 4
export const V4_SECRET_A = `["P2PK",{"nonce":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","data":"02${WALLET_XONLY_EVEN}"}]`;
export const V4_DIGEST_A = '8021b8ae16ffe5fbfb95e72f8f1a5765f2db2d7dbd407b7dd467c8e62d359eb4';
export const V4_SIG_A = '1c39b52e7a8dbb8975c9520c9bf4e2e72b677bbfdc5ae145333ed55de4a835bdf5f2f625f3c86074debee706ccf444f5aef1dc6f08f41bdfa3b9127379161a2d';
export const V4_SIG_A_AUX0 = '02cfb30c67c6176972c86521a3b4ecbe3885ad686717f06a624dd3885f4ed0eae6a1c5f32c43cc07154c06e8b1f1690de6e1fb3e3867b8b42e2a2bad95452544';
export const V4_SECRET_B = `["P2PK",{"nonce":"fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210","data":"02${WALLET_XONLY_ODD}"}]`;
export const V4_DIGEST_B = 'd65742c3648d78210a19a6779e29fe5e7c560a49b1480d9c76a23c3bca47b431';
export const V4_SIG_B = 'd259b073b40deaf58dddfe64b3b5bec146fbc095d12431a507e14a415dbd8cab19d58d51d21a5ef89d2816580433e4e052da3eb215a3cf85616c8ba1dc44f4e2';
export const V4_SIG_B_AUX0 = 'ef26e1470a12c038b62c290eeb9d740cb887ba2d17697ec1976f27c614ae4359214dab6a5f92cbc2200c376df4a9672ef1fc12aedeaa0c78199dd2af240822de';

// Vector 5
export const V5_CASHU_B = 'cashuBpGFteBpodHRwczovL21pbnQtMS5leGFtcGxlLmNvbWF1Y3NhdGF0gaJhaUgAmh8pMlPkHmFwgqNhYQhhc3hANDA3OTE1YmMyMTJiZTYxYTc3ZTNlNmQyYWViNGM3Mjc5ODBiZGE1MWNkMDZhNmFmYzI5ZTI4NjE3NjhhNzgzN2FjWCECvJCXmX2Br7LMc0a15DRak0a9KlBut5WFmKcvDPhRY-qjYWEQYXN4QGZlMTUxMDkzMTRlNjFkNzc1NmIwZjhlZTBmMjNhNjI0YWNhYTNmNGUwNDJmNjE0MzNjNzI4YzcwNTdiOTMxYmVhY1ghAp6OUFC4kKfWwJaNsWvB1dX6BA6h3ihPbsadYSmfZxBZYWRqTmljZSBsb29wIQ';
export const V5_CASHU_A = 'cashuAeyJ0b2tlbiI6W3sibWludCI6Imh0dHBzOi8vbWludC0xLmV4YW1wbGUuY29tIiwicHJvb2ZzIjpbeyJpZCI6IjAwOWExZjI5MzI1M2U0MWUiLCJhbW91bnQiOjgsInNlY3JldCI6IjQwNzkxNWJjMjEyYmU2MWE3N2UzZTZkMmFlYjRjNzI3OTgwYmRhNTFjZDA2YTZhZmMyOWUyODYxNzY4YTc4MzciLCJDIjoiMDJiYzkwOTc5OTdkODFhZmIyY2M3MzQ2YjVlNDM0NWE5MzQ2YmQyYTUwNmViNzk1ODU5OGE3MmYwY2Y4NTE2M2VhIn0seyJpZCI6IjAwOWExZjI5MzI1M2U0MWUiLCJhbW91bnQiOjE2LCJzZWNyZXQiOiJmZTE1MTA5MzE0ZTYxZDc3NTZiMGY4ZWUwZjIzYTYyNGFjYWEzZjRlMDQyZjYxNDMzYzcyOGM3MDU3YjkzMWJlIiwiQyI6IjAyOWU4ZTUwNTBiODkwYTdkNmMwOTY4ZGIxNmJjMWQ1ZDVmYTA0MGVhMWRlMjg0ZjZlYzY5ZDYxMjk5ZjY3MTA1OSJ9XX1dLCJ1bml0Ijoic2F0IiwibWVtbyI6Ik5pY2UgbG9vcCEifQ';

// Vectors 6 and 7: a synthetic keyset whose ID derives from its keys
export const V7_KEYS: Record<string, string> = {
  1: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  2: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
  4: '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
  8: '02e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
};
export const V7_ID_V1 = '004cc88c4e270576';
export const V7_ID_V2 = '01951dcaa787de07f3af1eae0f9a3cbd17f5553f0648000825769bb7bc72cef29c';
export const V7_ID_V2_FEE_100 = '01992203e0d82c7a83c7b3a48a5d1fa18833ce928caec5afcde9d3353051e33cb2';
export const V7_CASHU_B = 'cashuBo2FteBpodHRwczovL21pbnQtMS5leGFtcGxlLmNvbWF1Y3NhdGF0gaJhaUgBlR3Kp4feB2FwgaNhYQhhc3hANDA3OTE1YmMyMTJiZTYxYTc3ZTNlNmQyYWViNGM3Mjc5ODBiZGE1MWNkMDZhNmFmYzI5ZTI4NjE3NjhhNzgzN2FjWCEC5JPb8cENgPNYHkkEkwsUBMxsE5AO4HWEdPqUq-jEzRM';
export const V6_PROOF_TAG = '{"id":"004cc88c4e270576","amount":8,"secret":"[\\"P2PK\\",{\\"nonce\\":\\"fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210\\",\\"data\\":\\"02fff97bd5755eeea420453a14355235d382f6472f8568a18b2f057a1460297556\\"}]","C":"03726f336aeac6b2cc47f572159c2f7960fcf6665c651975cd1ef452a23956343d","dleq":{"e":"95d6030e33aeb31823b4ebd9fe8c872feafbeb3e7183ea95e5c470918f9e228e","s":"57580c38cebacc608ed3af67fa321cc23691f32c677e69e0176d052c9e0c07bd","r":"0000000000000000000000000000000000000000000000000000000000000003"}}';

// Vector 8: [input, expected] where null means reject
export const V8_MINT_URLS: Array<[string, string | null]> = [
  ['https://mint-1.example.com', 'https://mint-1.example.com'],
  ['https://Mint-1.Example.com/', 'https://mint-1.example.com'],
  ['HTTPS://MINT-1.EXAMPLE.COM///', 'https://mint-1.example.com'],
  [' https://mint-1.example.com ', 'https://mint-1.example.com'],
  ['https://mint-1.example.com:443', 'https://mint-1.example.com'],
  ['https://mint-1.example.com:8443/', 'https://mint-1.example.com:8443'],
  ['https://mint-1.example.com/Bitcoin/', 'https://mint-1.example.com/Bitcoin'],
  ['https://mint-1.example.com/a//b/', 'https://mint-1.example.com/a//b'],
  ['https://mint-1.example.com/?a=1', null],
  ['https://mint-1.example.com/Bitcoin#frag', null],
  ['https://user:pw@mint-1.example.com', null],
  ['mint-1.example.com', null],
  ['wss://mint-1.example.com', null],
  ['http://mint-1.example.com', null],
  ['https://mint-1.example.com/a%20b', null],
  ['https://mint-1.example.com/?', null],
  ['https://bücher.example/', 'https://xn--bcher-kva.example'],
  ['https://mint-1.example.com./', 'https://mint-1.example.com.'],
];

// Vector 9
export const V9_VIDEO_ID = 'cc'.repeat(32);
export const V9_VIDEO_D_TAG = 'synthetic-video-d-tag';
export const V9_NUTZAP_INFO = {
  kind: 10019,
  created_at: 1765500000,
  content: '',
  tags: [['relay', 'wss://relay.divine.video'], ['mint', MINT_1, 'sat'], ['pubkey', WALLET_XONLY_ODD]],
  pubkey: NOSTR_PUBKEY,
  id: 'e09cd4d1c780ccbbe6532ecdd2c9e1aa46ebfb9f992409379ce1ed279b6f6a9c',
  sig: '518553e92cd7673db07adfe64e5572fed6f9a3f1d9a65fc31d67a534cb2a1d96027f36d3a869957226a74c9a05812f1809b148b198fee097a04a863530d6dcf0',
};
export const V9_NUTZAP = {
  kind: 9321,
  created_at: 1765500100,
  content: 'Nice loop!',
  tags: [
    ['proof', V6_PROOF_TAG],
    ['unit', 'sat'],
    ['u', MINT_1],
    ['e', V9_VIDEO_ID, 'wss://relay.divine.video'],
    ['a', `34236:${NOSTR_PUBKEY}:${V9_VIDEO_D_TAG}`, 'wss://relay.divine.video'],
    ['k', '34236'],
    ['p', NOSTR_PUBKEY],
  ],
  pubkey: SENDER_PUBKEY,
  id: 'b5ff73f91963791701b99ededed73166d01a7734744a5a442a93cb68b46acda1',
  sig: '19f0bb747d6fe6e0bf53afe60b9542b5fc7c4026b631d51d70b96d6eb286f56bfa94f6b75c748019fafe95f93641618a4d94ced85def314e89d3f0fcd2248471',
};
