#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { readReleaseRpcContract } from '../release-contract-gate/rpc-contract.generated.mjs'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
try {
  const required = await readReleaseRpcContract(repoRoot)
  console.log(`release RPC source check OK — ${required.size} RPCs with exact argument keys`)
} catch (error) {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
