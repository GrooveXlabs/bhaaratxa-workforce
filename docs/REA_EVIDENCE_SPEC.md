<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
-->

# Bhaaratxa Workforce — Clean-Room Behavioral Specification (REA Evidence Baseline)

**Document Classification:** Proprietary & Confidential — Bhaaratxa Technologies Private Limited  
**Product:** Bhaaratxa Workforce (Desktop & Web AI Office Platform)  
**Version:** 1.0.0 (Phase 1 R2 Clean-Room Behavioral Specification)  
**Paired Architecture Spec:** `docs/BHAARATXA_ARCHITECTURE.md`

---

## Table of Contents

1. [Clean-Room Methodology & Target Identity](#1-clean-room-methodology--target-identity)
2. [Master REA Evidence & Node Registry](#2-master-rea-evidence--node-registry)
3. [Q1 — Electron Process & IPC Topology](#3-q1--electron-process--ipc-topology)
4. [Q2 — Multi-Agent Workspace Bus](#4-q2--multi-agent-workspace-bus)
5. [Q3 — Orchestrator Delegation & Approval Mechanics](#5-q3--orchestrator-delegation--approval-mechanics)
6. [Q4 — Deterministic Office Simulation Loop](#6-q4--deterministic-office-simulation-loop)
7. [Q5 — Runaway Loop & Budget Guardrails](#7-q5--runaway-loop--budget-guardrails)
8. [REA Coverage Boundaries, Residual Unknowns & Clean-Room Translation Notes](#8-rea-coverage-boundaries-residual-unknowns--clean-room-translation-notes)

---

## 1. Clean-Room Methodology & Target Identity

### 1.1 External Inspection Target Metadata
This specification captures the verified behavioral contracts, security boundaries, state machines, and timing invariants derived from an isolated black-box and static AST/boundary inspection using **REA (Reverse Engineer Anything)**:

| Attribute | Verified Value |
|---|---|
| **External Target Path** | `C:/temp/rea-target/munder-difflin` (strictly outside the Bhaaratxa Workforce repository root) |
| **Root Target SHA-256** | `8844c044f07dd814cff3010dcaa0d689c2a8a7e7dc99cbb08f4afea877584bad` |
| **Artifact Format** | `directory` |
| **Inventoried Relevant Files** | `1,817` |
| **Nested ASAR Containers** | `0` |
| **Invalid UTF-8 Files** | `0` |
| **Parse Failures (All Batches)** | `0` across Root + `Q1`–`Q5` (`172` core files analyzed across 5 disjoint feature batches + 2 root config files) |

### 1.2 Clean-Room Isolation Rules
1. **Zero Verbatim Target Artifacts:** Zero source code, inline comments, CSS design tokens, character names/art, or sprite/tile assets from `C:/temp/rea-target/munder-difflin` are reproduced in this document or in any Bhaaratxa Workforce deliverable.
2. **Abstract Expression Only:** All behaviors are specified strictly as **abstract state machines (ASCII diagrams and transition tables)**, **clean-room TypeScript/JSON contract interfaces**, **quantified timing/threshold invariants**, and **immutable REA Evidence citations (`ev_*`, `jag_node_*`, `jatr_*`)**.
3. **Repository Separation:** The target repository remains isolated in `C:/temp/rea-target/munder-difflin`; no code or scripts are reused from external or legacy workspaces (`C:/dev/bhaaratxa-desktop`, `D:/Bhaaratxa/bhaaratxa-platform`).
4. **Architectural Ownership:** Downstream implementation decisions in `docs/BHAARATXA_ARCHITECTURE.md` translate these verified behavioral guarantees into 100% original Bhaaratxa subsystems (Section 8 details every intentional architectural delta).

---

## 2. Master REA Evidence & Node Registry

All `ev_*`, `jatr_*`, and `jag_node_*` identifiers below bind directly to the static analysis artifacts generated against `C:/temp/rea-target/munder-difflin` (SHA-256 `8844c044f07dd814cff3010dcaa0d689c2a8a7e7dc99cbb08f4afea877584bad`).

### 2.1 Parent Analysis & View Evidence Registry (Root + Q1–Q5)

| Scope | Parent `ev_*` ID | Summary View `ev_*` ID | Files Selected / Unselected | AST Nodes | Findings | Parse Failures | Supporting View & Trace `ev_*` IDs |
|---|---|---|---:|---:|---:|---:|---|
| **Root Config** (`package.json`, `electron.vite.config.ts`) | `ev_a48e75f49dd955a0c39a4308988c417e40ec9acbf0768e7f81c190c8bcd5164b` | `ev_a627d8211f10a16d540f07b07c6914aae9b0265b2c5f359a22b3547b50a168a4` | 2 (`1` JS parsed) / 1,815 | 331 | 17 | 0 | Summary (`932 / 3424` examined/total) |
| **Q1: Electron Process & IPC Topology** | `ev_52d2d1998387c744ebc9477b9c7e91e03444994b7960a0375a5c709387e295cb` | `ev_1e7006846d11159d18116fd9573a4b0e4c80e6ffd4429d047f2ce9a701caac96` | 34 / 1,783 | 100,392 | 1,880 | 0 | **Electron/Bridge/Window:** `ev_6bd104a2d233b59d12fb7b8af710a97cebe5b56016ab340191e72efce720a798`; **IPC (771 rows):** `ev_fee48a386ce8acefa74ee325ae224e51b8986f31795bd2ec4cd016bef4a3cb30`, `ev_21c2c3cd344536af3108740e1f59a862684dee6d9663acaaff9c9a9d3f9a02c4`, `ev_f4cddf8c2ee1f3f77eeea4a7855037cfd8c4e2f694ac77b4594818bab376e8fe`, `ev_955afdf4c4d1a54e3730462579a4f0c48cb29237dc3406b43a343e544cb97b8d`, `ev_ac5a13f563a802a63f0773a8632659795d897378bde00da2bf67dfeae0236b46`; **Storage/Endpoint:** `ev_7af5092bed8542c8c26c4dac28486b3ca8bcd555c993ed6d77bafb8387a40db5`, `ev_9e8e991f95d61ca684fe24dca587ddbe8ff53f20e168fd7d438162e4629400d7`; **Modules:** `ev_033cf057d8e4a662b06c4995dd7df34a3e5c742c30debb188bdeb4de55680a24` (`1648`), `ev_f724049cc37dfed7233f4857d43777effb8cd5991f56975c3c2affbb27169c61` (`728`); **Traces (matched):** `ev_2044241ea59d898b2c1f77d4da48489dc5b6afdf62d28030c0837899791fe3fc`, `ev_3907218e3bf6f00edf7317102dac73a6fb6c289a64a3ebfc3fc7240c415798cb`, `ev_41da2c02ae79059026b1132e3995959c935c3c6527d3ad498b1fef634ac374a2` |
| **Q2: Multi-Agent Workspace Bus** | `ev_e080057af3b191c06c84b489a4070d842bb8a32b6b3e174df7fb5afd4e62feb4` | `ev_94387280c41a548021c2cf00496f1e059ca0084df3d70b98fff1dbedd514dd3a` | 34 / 1,783 | 68,202 | 1,020 | 0 | **Storage:** `ev_db32d3446212a7fa1dba3e6abbef68de92df6feb03152858abaabe470babac35`; **Endpoint:** `ev_70f16494127072e98a259927772fd75a40ce1f7172239737f3446f49ed6fc545`, `ev_38dd2470a1db03aa73131a9df8a45cd852e2314bcf53b61747dd0c0ee2af52e1`; **Modules:** `ev_ece89b2f1ad4c80c2aac7320b58c9aa31d93ed5d575724f1c4fb46edb86ce7b4` (`1554`), `ev_d4989e33a99044d6ffeba604c05e6dced12b98518142da75fb64a23c0fcd6281` (`634`); **Trace (matched):** `ev_04ce0bf0ff61f7fe6f641d25468400f69ca0411dd3e8d87fba8c4a714329fb42`; **Traces (`no-match`):** `ev_c671f35f9a044d27f9db8930a30f353e23b03bca67c977367bfd197b03e5c97d`, `ev_f9805fdb955993dc5be5251ec7aab3e92c4dfc3d52a6692817dcb2b880ad87c6` |
| **Q3: Orchestrator Delegation & Approval** | `ev_baef9327fbccda16a21a09e5366376b30154bb4fc6e570d25e33f10780c70cd3` | `ev_38105db7b62317a9529e4b8cc8dd8effc2467f10c9fb943f3fbe948c47a99f1f` | 38 / 1,779 | 59,476 | 861 | 0 | **Endpoint/IPC (17 rows):** `ev_2efd1d281ad6ef1ed036bb7618531306b62721d21ceade8289de40903e56d914`, `ev_9bb309c3f8f3e948f23cafaad92b4670c2d7b35452d67fe683379c5a44196811`; **Modules:** `ev_395a2210c4abd7de4b5db430989dc6c8e1a129119e20cb094620a9e5b0d4963d` (`1496`), `ev_c1e0d6a6d7bfbc0b9a3e7e0df68d60470d89ba5a64a46ac4082ef5758b9cee77` (`576`); **Trace (matched):** `ev_08d41006302f93ffeb55684389d3c1768d6d9c013cc36e11f5c76a924e348ae8`; **Traces (`no-match`):** `ev_869de3ec6497ad09a579f140fc84c26729f4a4558c54e765f2c6d4ad48123fa7`, `ev_c2aca9bb913df237d727745bc8114b154952c7ef9216e4fd5609e54c5333c2ca` |
| **Q4: Deterministic Office Simulation Loop** | `ev_c485eaccada506a99d7a2dc5fbd78f7e0adc612dfa7a9670d8f478ee6f91d6a6` | `ev_012975d84558343851d25e6f85d9d14f1f62944888776d0cf6507ea107ee5e76` | 32 / 1,785 | 46,697 | 435 | 0 | **Modules:** `ev_dc6e94a6ccf5699b193a747be777a16b9af8a4e43fbfe60d1aab1a3556ee54b2` (`1202`), `ev_37ac9d40b65429f27b2fe888e5621cc28cc208e9b0e8f7a6bb408933e1ed07d5` (`282`); **Traces (matched):** `ev_5ba12c63195317c79ae20ddce52e7d10b47a520987b694986b37b7fa8fc1f3b0`, `ev_39797055620569f4929478edfefc6edb053a79aa86808d320308778e6d16f921` |
| **Q5: Runaway Loop & Budget Guardrails** | `ev_f4654256fe403276494744f28ea9e74aaa014df886b6f1de7143982220e339f6` | `ev_c2929b13401a73c97b860ffc105a9f6dc651bdd56b97db01395cc88f191f1eba` | 34 / 1,783 | 34,378 | 512 | 0 | **Storage/Endpoint (7 rows):** `ev_b158f76c9433fdd21e5a55ded7f3f9d49d1b15af971c962faf2d3942502ab543`; **Modules:** `ev_db5da5437283bc829f73b23ff5dc3b2615791c597a8c55734421567dbc8b062b` (`1256`), `ev_757990f7026c9080b7e933e0a336a4093073758a53334aab4ace857753e70b4b` (`336`); **Trace (matched):** `ev_b7780db7e9f66ead5f3bfe93eaf486fd76ec04c9850a3a4fef1e35e62c2efb98`; **Traces (`no-match`):** `ev_032572fd0b5679e5de221943cd4801d46447970b121464ebb33feec449c3e72a`, `ev_d9156b352ad034a2ef959fa921670d4bd21e4de297a29f1efb73e9e9d83908cf` |

### 2.2 Feature Trace Registry (`trace_application_feature`)

| Batch | Trace `ev_*` ID | `trace_id` (`jatr_*`) | Status | `matched_seeds` | `traced_nodes` | `traced_edges` | `terminal_paths` | `observed_facts` | `inferred_facts` | `unavailable_facts` |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| **Q1** | `ev_2044241ea59d898b2c1f77d4da48489dc5b6afdf62d28030c0837899791fe3fc` | `jatr_dc08cc8568c6cd60a0458c5202f8dcd81731cdd278b719c4ffa58e9696d16088` | `partial` | 1 | 4,663 | 5,725 | 1,789 | 6,729 | 2,874 | 1,783 |
| **Q1** | `ev_3907218e3bf6f00edf7317102dac73a6fb6c289a64a3ebfc3fc7240c415798cb` | `jatr_af3aebda01b0a1b6b49bbd4ecf7ca14fc2d157884940cab4558d5271860779ed` | `partial` | 1 | 4,663 | 5,725 | 1,789 | 6,729 | 2,874 | 1,783 |
| **Q1** | `ev_41da2c02ae79059026b1132e3995959c935c3c6527d3ad498b1fef634ac374a2` | `jatr_0858e240ca3271bffd5a8337cc4dbd85e8dc01ba0d3070da23f03d2acb1445d8` | `partial` | 2 | 4,663 | 5,725 | 1,789 | 6,729 | 2,874 | 1,783 |
| **Q2** | `ev_04ce0bf0ff61f7fe6f641d25468400f69ca0411dd3e8d87fba8c4a714329fb42` | `jatr_e2a8837ef0bdb21211b7593918677b71f235fc98c34402c331b277e4593684be` | `partial` | 2 | 4,014 | 4,517 | 1,785 | 5,779 | 1,680 | 1,783 |
| **Q2** | `ev_c671f35f9a044d27f9db8930a30f353e23b03bca67c977367bfd197b03e5c97d` | *(cross-batch seed)* | `no-match` | 0 | — | — | — | — | — | — |
| **Q2** | `ev_f9805fdb955993dc5be5251ec7aab3e92c4dfc3d52a6692817dcb2b880ad87c6` | *(cross-batch seed)* | `no-match` | 0 | — | — | — | — | — | — |
| **Q3** | `ev_08d41006302f93ffeb55684389d3c1768d6d9c013cc36e11f5c76a924e348ae8` | `jatr_f8abae12c30e195cfaa91baeeaab2fb5f21e2abd89844a8ced39aa9c0dbd9a28` | `partial` | 2 | 3,964 | 4,332 | 1,783 | 5,754 | 1,308 | 1,779 |
| **Q3** | `ev_869de3ec6497ad09a579f140fc84c26729f4a4558c54e765f2c6d4ad48123fa7` | *(cross-batch seed)* | `no-match` | 0 | — | — | — | — | — | — |
| **Q3** | `ev_c2aca9bb913df237d727745bc8114b154952c7ef9216e4fd5609e54c5333c2ca` | *(cross-batch seed)* | `no-match` | 0 | — | — | — | — | — | — |
| **Q4** | `ev_5ba12c63195317c79ae20ddce52e7d10b47a520987b694986b37b7fa8fc1f3b0` | `jatr_0fb494bb5fa1aa1a97a927dc125fe8b05fa148cd67514a009a0897e3670d46b7` | `partial` | 2 | 3,664 | 3,968 | 1,787 | 5,598 | 618 | 1,785 |
| **Q4** | `ev_39797055620569f4929478edfefc6edb053a79aa86808d320308778e6d16f921` | `jatr_a5cd49ff5a06125657a5df35fb4b4e116496ae5d1664ef825bee2c3e2f25b00b` | `partial` | 2 | 3,664 | 3,968 | 1,787 | 5,598 | 618 | 1,785 |
| **Q5** | `ev_b7780db7e9f66ead5f3bfe93eaf486fd76ec04c9850a3a4fef1e35e62c2efb98` | `jatr_792a2b355db6ffdbc46112d942f027fb647e763c6423d6ca72256cde3c5caee5` | `partial` | 2 | 3,718 | 4,026 | 1,787 | 5,664 | 737 | 1,783 |
| **Q5** | `ev_032572fd0b5679e5de221943cd4801d46447970b121464ebb33feec449c3e72a` | *(cross-batch seed)* | `no-match` | 0 | — | — | — | — | — | — |
| **Q5** | `ev_d9156b352ad034a2ef959fa921670d4bd21e4de297a29f1efb73e9e9d83908cf` | *(cross-batch seed)* | `no-match` | 0 | — | — | — | — | — | — |

### 2.3 Key Module & Boundary `jag_node_*` Registry (Q1–Q5)

| Batch | Target Module / Boundary Scope | Verified `jag_node_*` ID(s) | REA Node Kind / Role |
|---|---|---|---|
| **Q1** | `src/main/index.ts` (BrowserWindow) | `jag_node_726b858efa5b3e2bbedfc65576af27743bc72d36cefafebc2b55208b756bb17b` | `browser-window` (lines 4231–4258) |
| **Q1** | `../preload/index.js` (declared preload) | `jag_node_496e79870b0771b65e8b72574f6dfca7d085e39765ca5a186bacf4b6742aa2b5` | `electron-preload` (line 4242) |
| **Q1** | `src/preload/index.ts` (`cth` bridge) | `jag_node_c4ea91be6084c9f6010701dd79bb092289d54135d3ba0c0ed931b968afa155b3` | `context-bridge-api` (`api_key: "cth"`, line 1923) |
| **Q1** | `src/core/host.ts` | `jag_node_050397c3c9a2bff0bab4d216f921a45688e6d9e8c63139783f13a4a8b365bbb4` | `javascript-module` (`source-module`) |
| **Q1** | `src/core/guardedFile.ts` | `jag_node_03b2016d71929a8f1140353fe0379d8962579b34c7fa2aed206bc2de90401528` | `javascript-module` (`source-module`) |
| **Q1** | `src/core/sealedSecrets.ts` | `jag_node_0ac9cfe7c4e7a1479345c4d6bd72db6e17b4926e003074a71174e15d4f98c352` | `javascript-module` (`maskSecret`) |
| **Q1** | `src/main/navigationGuard.ts` | `jag_node_09e7dca893a036bfdca26afb5e51bb7f61b959a62f91192d6a60cd3b2f20694f` | `javascript-module` (`isOwnPage`) |
| **Q1** | `src/main/fs.ts` | `jag_node_0b181de60857212866780edbcddba936ebdb0cac6715db31b43dae7d625e8670` | `javascript-module` (`writeFileText`) |
| **Q1** | `src/main/ptyEnv.ts` | `jag_node_01f1e038a5b855dcc21eaffea93f94fa69047ea496525dc5ad9cfbbb7e3532c8` | `javascript-module` (`buildPtyEnv`) |
| **Q1** | `src/main/shellEnv.ts` | `jag_node_01627cc3da94ea03fe818bb571b8e1ccba834278d79330bbda5392577dc445f1` | `javascript-module` (`refreshShellPath`) |
| **Q1** | `src/main/floorGate.ts` | `jag_node_16e5b1625418efea7e1ed8003c817aeea975326d9326168e7c87cccaffc80382` | `javascript-module` |
| **Q1** | `src/main/floorNumber.ts` | `jag_node_01b78f917b67259897e281f8e252f34ba63356027d35121b79bedb9bb584bed5` | `javascript-module` |
| **Q1** | `src/main/sharedData.ts` | `jag_node_09dad24351e69af92a4829ca55a50a8e379fe6d76dda63c59b360db4e78a99b3` | `javascript-module` |
| **Q1** | `src/main/integrationBroker.ts` | `jag_node_06fe8c44d332d7bc917457d44117ef4b9325dcadf52560fab5165232ef8cff95`, `jag_node_0500f6b8cea8b32c548ff5b60cddfaffaf8f9bd2265fcacf69fb9c51c8838a7c` | `javascript-module` & `endpoint` (`call:fetch`) |
| **Q1** | `src/main/index.ts` (SQLite storage) | `jag_node_e9c32e18623f416ebb6e3c35fcaf2fafec66ae3fc566ae2273ce9a903d7e25c9` | `storage` (`sqlite`, line 1174) |
| **Q1** | `src/renderer/src/components/terminalPool.ts` | `jag_node_0a743c03a4257cef26ed35ab095c734f329c65d42434c990b1b708a0580603ac`, `jag_node_0ca113bdec5171ecf3aeab3529366e07203e22da09e7d77f98eb07d9b98f4764` | `javascript-module` (`useCliSetup`, `answerTerminalProbe`) |
| **Q2** | `src/main/hiveCommitQueue.ts` | `jag_node_015a29c5fd6c88193ed34702987c086464cdf8e040307dcf635ada9f9adbd105` | `javascript-module` (`source-module`) |
| **Q2** | `src/main/hive.ts` | `jag_node_bcbed0344726f370448e9b92699007193b8e145bfc288eb98cf98d3365bacdcb`, `jag_node_0841f9f9a9871920c80cca1b4bc86b2f8e8e720b91434f248c2d7226ced33e00` | `endpoint` (`route: "command"`), `javascript-module` (`HOOK_SHIM`) |
| **Q2** | `src/main/db.ts` | `jag_node_b3d8882f4ea0e45aadc5b9fac7ad237b6a553d605c35d4dd24058aff8a1b816d` | `storage` (`sqlite`, `call:Database` at line 85) |
| **Q2** | `src/main/roster.ts` | `jag_node_02152d0db0715e4c9694bf77a467a9baaa00d1fb49b9fde53ac2418c42ad6386` | `javascript-module` |
| **Q2** | `src/main/damagedFile.ts` | `jag_node_0e2e005539f8deb373482ded65708f17b4ae1089e5a73c230b29a2c7e6cc0333` | `javascript-module` |
| **Q2** | `src/main/config.ts` | `jag_node_04af331b6d144ae37a13f75d9ce054bb1e2772fd83b55047abf4ac2a21203a5c` | `javascript-module` |
| **Q2** | `src/core/gitSafe.ts` | `jag_node_0145a3908c7558783d529096ef971f2407ced2959ec20d50c4ea75125f726297` | `javascript-module` |
| **Q2** | `src/core/worktreeBase.ts` | `jag_node_0616ffe866844350cea509db0d32426ec5fa1cda25f74594a897678624617662` | `javascript-module` |
| **Q2** | `src/shared/hiveRepo.ts` | `jag_node_0037ba13e439150ee75b9e0c330e8297a6845ce15eb4ad6033e864a390b0aad1` | `javascript-module` |
| **Q2** | `src/shared/handoff.ts` | `jag_node_02c44e7531aa04b50fb61d5d36db4c3d1caddacb504e97837a764262bbfaeba9` | `javascript-module` |
| **Q2** | `src/shared/ticketKeys.ts` | `jag_node_034cff3606115c5a8c4c6fd21bc7e4ff8b0d0aafa2bb42ba0cd3fb24b887d667` | `javascript-module` |
| **Q2** | `src/shared/worktreeList.ts` | `jag_node_0d54050e92980a70174eb5d6529a1183952772e88c0bddd155c87fd740d71dc8` | `javascript-module` |
| **Q3** | `src/core/spawnAgent.ts` | `jag_node_02f5d112829f015e7c9a4efb331c360d54c03dd1b3f4c626ec316bd7ae553e54` | `javascript-module` (`source-module`) |
| **Q3** | `src/core/hookServer.ts` | `jag_node_0cec59f6e9c212fa7132a71cafe65726613e78826ef8d0caf3450f41976a0360` | `javascript-module` (`HookServer`) |
| **Q3** | `src/main/control.ts` | `jag_node_044d4b57d5aac295cf1223f588d11247c4c0a1c3682def9d5bdb42b69762c70a` | `javascript-module` (`ControlRegistry`) |
| **Q3** | `src/main/workerWake.ts` | `jag_node_07a8faede23570fd667d4ee031c5efd65a96adbdf03353af6b8e40a912b4e01f` | `javascript-module` (`classifyHook`) |
| **Q3** | `src/main/wakeFiling.ts` | `jag_node_0cf385cc53a4bc79b0a92e23bc9e736ea7630c5e01a3a4af269a8418d2732aef` | `javascript-module` (`WakeFiling`) |
| **Q3** | `src/main/hookTransport.ts` | `jag_node_11377541318dcecaccd1b9ecae02c9b240a2741c1870c7638dab87538fd18c5b`, `jag_node_879c437f3a18cfa47aadd642efe7fd7fc4d46fde7382a3c9b296df65120e1064`, `jag_node_b8411d33a98cf930be50df87485c5eb7e3dbe8cd7d286502d72a7ce52033f381` | `javascript-module` & `endpoint` (`http`, `command`) |
| **Q3** | `src/main/realtime.ts` / `src/main/realtimeActionIpc.ts` | `jag_node_1683447419caad23a52b17ea53ac346aedc1077f1bf9971a8b71ccfb021c23b6`, `jag_node_899c6e090f964e73999b315c2c9469c5a4b05f600e0062e8ba329bf7db26d70e`, `jag_node_dfecde080335900850e9370bd68071280961d1edea4c9cb21e1afa772071f50f`, `jag_node_06ad32bd2510309cbb5de040ec6b298b3ac0f0932fda7b146d6cf97fc617e73a`, `jag_node_8d544d0b4a4df4a1ae291fe0c7ef7fad0b8eb7108386be550bbe2a1b81883bcd` | `ipc-handler` (`realtime:hasKey`, `realtime:mintToken`, `realtime:action*`) |
| **Q3** | `src/shared/humanAsk.ts` | `jag_node_00509901fcb59c8fdd3925eba67c27a5b6a7cfca2c821e01ec0b8ead662cea7d` | `javascript-module` |
| **Q3** | `src/shared/openQuestion.ts` | `jag_node_15f25a427bf5dc644856e2bf6922d03bc7c6e5bed80a47e4b1a2fad8e9d9c07e` | `javascript-module` |
| **Q3** | `src/renderer/src/hooks/queueDelivery.ts` | `jag_node_01f1fdf6ca8dc7506800f7a9c8809d06b21dcfc9ebcfdacd2ddc7765ab42833c` | `javascript-module` |
| **Q4** | `src/renderer/src/scene/office/Character.ts` | `jag_node_0d0bb1bd2ba1582cda1a5d324059ff097913e7b98f156878e6789b5d46cf1e8b` | `javascript-module` (`source-module`) |
| **Q4** | `src/renderer/src/scene/office/MessageEnvelope.ts` | `jag_node_18ea2337ed120a374f1639ff63fc5e55012cd82d29332b0c7ea7500dc45451e0` | `javascript-module` |
| **Q4** | `src/renderer/src/scene/office/ToolBubble.ts` | `jag_node_037b0fcc03ac0765f9b7f4b2b6adbcc9c08046949ee1448f1f5224f219a3d5a2` | `javascript-module` |
| **Q4** | `src/renderer/src/scene/office/floorPause.ts` | `jag_node_08a3a131c45ea5844e99314b3cb9548e0e85d753056a5658597d555087aa7335` | `javascript-module` |
| **Q4** | `src/renderer/src/scene/office/themeLoader.ts` | `jag_node_0d22d232a8af95c477f20344e8f245ef09eacb7f347ab6bb4ea4dbbc9d6ce1c0` | `javascript-module` |
| **Q4** | `src/renderer/src/scene/office/SeasonDecor.ts` | `jag_node_1e58845e40bbc40610f1ad03cd0b6f6be9597178577e102e1b0e9db1d16862fe` | `javascript-module` |
| **Q4** | `src/shared/hookEvents.ts` | `jag_node_00656cafcdec2c0f3303426594b376a7179e658373414eb0cd23c339212c75f8` | `javascript-module` |
| **Q4** | `src/shared/agentLive.ts` | `jag_node_2d9031128650ceb60131d583df16dc8cb89e41f63df82fc98296a1c56075c385` | `javascript-module` |
| **Q4** | `src/shared/floorActionWord.ts` | `jag_node_0ae1f1bdfc4250dbe5041a75c0c7388227cfb4f24d76a51e406e1b91a3f4e15a` | `javascript-module` |
| **Q5** | `src/main/breaker.ts` | `jag_node_177f9f2fa16ca105a9d6c6a0b1438d8d474e13e40c58118d49f7af99ef2a8056` | `javascript-module` |
| **Q5** | `src/main/telemetry.ts` | `jag_node_0ca7e276124938fd9f30d2f796ed41b4000ef509f046e93bfbecff79339b5a24` | `javascript-module` |
| **Q5** | `src/main/transcript.ts` | `jag_node_0446b35671ab286f82af23bdfd924361cde19e4f6ca58877690179b02d347a7c` | `javascript-module` |
| **Q5** | `src/main/staleAgents.ts` | `jag_node_11e7024b502857db60a66cd043ecf9ae9d09b6446d7b3f7c2ea21dd92e07953f` | `javascript-module` |
| **Q5** | `src/main/tokenUsage.ts` | `jag_node_12ffea127ea38438f5e989f111563dcf862d27af188a6e59c68fe74d0a4022c2` | `javascript-module` |
| **Q5** | `src/main/pricing.ts` | `jag_node_183d8d9ed526ee3b866dc26b58c8dede769ce3f35239362422d5d6876c5d83b4` | `javascript-module` |
| **Q5** | `src/shared/tokenLimits.ts` | `jag_node_27bc7bc3ed1c733d2609a8e4d7848541c16b3d50214b8e2444eb7de0df9d71fa` | `javascript-module` |
| **Q5** | `src/shared/realtimePricing.ts` | `jag_node_08a1d178a0fe8657f3be8f050e0a49fda37396d643b279181d38b66c7c965aa7` | `javascript-module` |
| **Q5** | `src/renderer/src/realtime/costStore.ts` | `jag_node_1dd3c4ed7d3593803138167f8bcab505727e5be912056b27c53170b782ad84cb` | `javascript-module` |
| **Q5** | `src/renderer/src/components/limits/limitsView.ts` | `jag_node_36dcd0ee9196bcf4ff8a8265d73202b65b0e7123f04bbc27c45bda2ad82b6cb5`, `jag_node_e7ee3423c8f32d7f35ce5c1f546658449d9493e35a446f66f9276daa4f85418e` | `storage` (`local-storage` get/setItem) |

---

## 3. Q1 — Electron Process & IPC Topology

**Evidence Basis:** `ev_52d2d1998387c744ebc9477b9c7e91e03444994b7960a0375a5c709387e295cb`, `ev_1e7006846d11159d18116fd9573a4b0e4c80e6ffd4429d047f2ce9a701caac96`, `ev_6bd104a2d233b59d12fb7b8af710a97cebe5b56016ab340191e72efce720a798`, `ev_fee48a386ce8acefa74ee325ae224e51b8986f31795bd2ec4cd016bef4a3cb30`, `ev_21c2c3cd344536af3108740e1f59a862684dee6d9663acaaff9c9a9d3f9a02c4`, `ev_f4cddf8c2ee1f3f77eeea4a7855037cfd8c4e2f694ac77b4594818bab376e8fe`, `ev_955afdf4c4d1a54e3730462579a4f0c48cb29237dc3406b43a343e544cb97b8d`, `ev_ac5a13f563a802a63f0773a8632659795d897378bde00da2bf67dfeae0236b46`, `ev_7af5092bed8542c8c26c4dac28486b3ca8bcd555c993ed6d77bafb8387a40db5`, `ev_9e8e991f95d61ca684fe24dca587ddbe8ff53f20e168fd7d438162e4629400d7`, `ev_2044241ea59d898b2c1f77d4da48489dc5b6afdf62d28030c0837899791fe3fc` (`jatr_dc08cc85...`), `ev_3907218e3bf6f00edf7317102dac73a6fb6c289a64a3ebfc3fc7240c415798cb` (`jatr_af3aebda...`), `ev_41da2c02ae79059026b1132e3995959c935c3c6527d3ad498b1fef634ac374a2` (`jatr_0858e240...`), plus `jag_node_726b858e...`, `jag_node_496e7987...`, `jag_node_c4ea91be...`, `jag_node_09e7dca8...`, `jag_node_0b181de6...`, `jag_node_03b2016d...`, `jag_node_0ac9cfe7...`, `jag_node_01f1e038...`, `jag_node_01627cc3...`, `jag_node_0a743c03...`, `jag_node_0ca113bd...`, `jag_node_16e5b162...`, `jag_node_01b78f91...`, `jag_node_09dad243...`, `jag_node_06fe8c44...`, `jag_node_0500f6b8...`, `jag_node_e9c32e18...`.

### 3.1 IPC Channel Inventory & Pairing Coverage

Across the IPC inspection views (`ev_fee48a38...`–`ev_ac5a13f5...`), **771 IPC rows** were verified (`503` `ipc-channel` rows + `268` `ipc-handler` rows), covering **273 unique literal channels** and **7 dynamic channels**:

| Direction & Primitive | Observed Count | Pairing Status | Behavioral Invariant |
|---|---:|---|---|
| **Renderer → Main `invoke` (literal)** | 229 | Paired against 217 Main `handle` handlers | Asynchronous request/response RPC; 12 literal Q1 renderer channels live outside Q1's 34-file slice (5 `realtime:*` handlers verified in Q3 `ev_2efd1d28...`; 7 in unselected main modules). |
| **Renderer → Main `send` (literal)** | 3 | Paired against Main `on` | Fire-and-forget asynchronous notifications. |
| **Renderer → Main `sendSync` (literal)** | 3 | Paired against Main `on` (total 6 Main `on` handlers) | Strictly bounded to 3 channels: `app:readClipboardSync`, `config:homeSync`, `roster:readSync` — used solely for synchronous boot store hydration and paste-race elimination. |
| **Main → Renderer `on` listeners (literal)** | 38 | Pushed by Main `webContents.send` | Unidirectional state/event streaming to windows. |
| **Main → Renderer `on` listeners (dynamic)** | 7 | `pty:<topic>:${id}` template | Per-PTY push subscriptions (`codex-folders`, `data`, `exit`, `relaunch`, `login`, `cli-missing`, `cli-setup`) registered in preload (`jag_node_c4ea91be...`). |

#### Channel Namespace Distribution (273 Literal Channels)

| Namespace Family | Literal Channels | Namespace Family | Literal Channels |
|---|---:|---|---:|
| `hive:*` | 57 | `update:*`, `skills:*`, `telemetry:*`, `webhook:*` | 5 each |
| `pty:*` | 17 | `workers:*`, `triggerHistory:*`, `floor:*`, `hire:*`, `worktrees:*`, `window:*` | 4 each |
| `git:*` | 14 | `terminal:*`, `history:*`, `graphics:*`, `missions:*`, `providerKey:*`, `customSecret:*` | 3 each |
| `config:*` | 13 | `github:*`, `integrity:*`, `dialog:*`, `roster:*`, `triggers:*` | 2 each |
| `app:*`, `fs:*`, `control:*`, `realtime:*` | 11 each | Single-channel namespaces (`ide`, `power`, `session`, `memory`, `analytics`, `telegram`, `hero`, `appMenu`, `drop`, `dev`, `clipboard`, `tools`, `trigger`, `voice`, `folder`, `models`) | 1 each |
| `integrations:*`, `slack:*` | 10 each | | |
| `kg:*`, `webhooks:*` | 7 each | | |
| `codex:*` | 6 | **Total Unique Literal Channels** | **273** |

#### Cross-Batch Reconciliation of Unpaired Q1 Transmissions (12 Channels)
- **Verified in Q3 (`ev_2efd1d28...`):** `realtime:action`, `realtime:action:cancel`, `realtime:action:confirm`, `realtime:hasKey`, `realtime:mintToken` (`jag_node_16834474...`, `jag_node_899c6e09...`, `jag_node_dfecde08...`, `jag_node_06ad32bd...`, `jag_node_8d544d0b...`).
- **Outside Q1–Q5 Selected Slices (7 channels):** `config:setAgentTokenCap`, `hive:textSearch`, `update:checkNow`, `update:current`, `update:openRelease`, `update:simulate`, `voice:terminal`.

### 3.2 `BrowserWindow` & `contextBridge` Security Boundary

**Evidence:** `jag_node_726b858e...`, `jag_node_496e7987...`, `jag_node_c4ea91be...`, `jag_node_0ac9cfe7...`, `jag_node_16e5b162...`, `jag_node_01b78f91...`, `jag_node_09dad243...`, `jag_node_06fe8c44...`, `jag_node_0500f6b8...`.

```ts
// Clean-Room Security Boundary Contract (Q1)
export interface WindowSecurityPolicy {
  readonly contextIsolation: true;
  readonly nodeIntegration: false;
  readonly sandbox: true;
  readonly backgroundThrottling: false;
  readonly preloadPath: string;
  readonly sessionPartition: 'default' | `persist:floor-${number}`;
}

export interface WriteOnlySecretBridgeContract {
  setProviderKey(providerId: string, plaintextKey: string): Promise<void>;
  setCustomSecret(secretName: string, plaintextValue: string): Promise<void>;
  setIntegrationSecret(integrationId: string, plaintextSecret: string): Promise<void>;
  listConfigured(): Promise<Array<{ id: string; configured: boolean; maskedTail?: string }>>;
  clearSecret(id: string): Promise<void>;
  // INVARIANT: No IPC method ever returns plaintext secrets to preload or renderer.
}
```

- **Isolation Invariants:**
  1. Renderer processes execute inside Chromium sandbox with `contextIsolation: true` and `nodeIntegration: false`, receiving one typed bridge object (`cth` in reference; `bhaaratxa` in Bhaaratxa Workforce) via `contextBridge.exposeInMainWorld`.
  2. Multi-floor windows isolate storage/cookies/cache via dedicated Chromium session partitions (`persist:floor-<seq>`), coordinated across main modules (`jag_node_16e5b162...`, `jag_node_01b78f91...`, `jag_node_09dad243...`).
  3. Secret setters (`providerKey:set`, `customSecret:set`, `integrations:setSecret`) are strictly **write-only** (`jag_node_0ac9cfe7...`); outbound network calls requiring credentials are brokered solely inside Main (`jag_node_06fe8c44...`, `jag_node_0500f6b8...`).

### 3.3 Navigation Guard State Machine

**Evidence:** `jag_node_09e7dca8...` (`isOwnPage`), `ev_6bd104a2...`.

```text
  web-contents-created(wc)
     │
     ├──▶ will-navigate / will-redirect (targetUrl)
     │       ├──[isOwnPage(targetUrl) === true]──────────────────────▶ ALLOW (in-app)
     │       ├──[isOwnPage === false AND isWebAddress(targetUrl)]────▶ BROWSER (preventDefault + OS external browser)
     │       └──[otherwise: arbitrary file:, blob:, javascript:, creds]▶ STOP (preventDefault silently)
     │
     ├──▶ setWindowOpenHandler(details)
     │       ├──[isWebAddress(details.url)]──▶ OS external browser + return { action: 'deny' }
     │       └──[otherwise]────────────────────▶ return { action: 'deny' }
     │
     └──▶ will-attach-webview ───────────────▶ unconditional preventDefault()
```

| Predicate / Event | Exact Behavioral Rule |
|---|---|
| **`isOwnPage(url)`** | True iff `(devMode && (url.protocol === 'http:' \|\| url.protocol === 'https:') && url.origin === devServerOrigin)` OR `(url.protocol === 'file:' && resolvedPathMatchesEntryHtml(caseInsensitiveOnWinAndMac))`. |
| **`isWebAddress(url)`** | True iff `(url.protocol === 'http:' \|\| url.protocol === 'https:') && url.username === '' && url.password === ''`. |
| **Popups & Webviews** | `setWindowOpenHandler` always returns `{ action: 'deny' }` (optionally opening validated `isWebAddress` externally); `will-attach-webview` unconditionally calls `preventDefault()`. |

### 3.4 PTY Owner Routing, Coalescing, Shim Bypass & Serialized Submit Contract

**Evidence:** `ev_2044241e...`, `ev_3907218e...`, `ev_41da2c02...`, `jag_node_01f1e038...`, `jag_node_01627cc3...`, `jag_node_0a743c03...`, `jag_node_0ca113bd...`.

```ts
// Clean-Room PTY Routing, Coalescing & Serialized Submit Contracts (Q1)
export interface PtySessionBinding {
  ptyId: string;
  ownerWebContentsId: number | null; // Stream isolation per floor window
  pid: number;
  lastOutputAt: number;
  hasOutput: boolean;
  crashRingTail: string;             // Bounded 8,192-char diagnostic ring buffer
}

export interface PtyStreamCoalescerPolicy {
  readonly flushIntervalMs: 16;      // Batch IPC flush window
  readonly maxBufferBytes: 65_536;   // Immediate flush threshold (64 KB)
  readonly crashRingChars: 8_192;    // Updated synchronously on every raw chunk
}

export interface TerminalProbeReply {
  ptyId: string;
  cols: number;
  rows: number;
  hasHumanDraft: boolean;
  hasInteractiveMenu: boolean;
  hasPermissionPrompt: boolean;
}
```

1. **Owner-Scoped Routing:** Every PTY binds an `owner: PtyOwner | null` (`WebContents` wrapper). Data, exit, relaunch, login, and setup frames route exclusively to the owning window, preventing cross-floor terminal leakage.
2. **Output Coalescing & Crash Ring:** Raw PTY chunks synchronously update `lastOutputAt`, `hasOutput`, and the `8,192`-char crash `tail`, while renderer IPC frames coalesce over a **`16 ms`** window or flush immediately at **`64 KB`**.
3. **Windows `.cmd` Shim Bypass:** On `win32` prompt-carrying spawns, npm/pnpm/yarn `.cmd` shims are parsed into `{ interpreter: 'node' | 'bun' | 'deno', scriptPath }` and spawned directly with an argv array (`shell: false`), eliminating `cmd.exe`'s 8,191-character command line ceiling, newline truncation, and parenthesis parsing defects.
4. **Serialized Submit State Machine (`PtySubmitter`):**

```text
  enqueueSubmit(ptyId, req) ──(per-ptyId Promise chain)──▶ [1. Check withdrawnRefs]
     │                                                          │ (not withdrawn)
     │                                                          ▼
     │                                                   [2. PID identity check (pressOnly)]
     │                                                          │
     │                                                          ▼
     │                                                   [3. Readiness Gate]
     │                                                    • READY_TIMEOUT_MS = 30,000 ms
     │                                                    • READY_BOX_LIMIT_MS = 120,000 ms
     │                                                    • BOX_STABLE_MS = 60,000 ms
     │                                                          │
     │                                                          ▼
     │                                                   [4. Compaction / Open-Turn / Earlier-Send Hold]
     │                                                    • COMPACT_HOLD_MAX_MS = 600,000 ms (10 min)
     │                                                    • earlierSendClear check
     │                                                          │
     │                                                          ▼
     │                                                   [5. Renderer Terminal Probe (300 ms)]
     │                                                    • terminal:probe -> terminal:probe:reply
     │                                                    • Verify cols/rows parity, !hasHumanDraft,
     │                                                      !hasInteractiveMenu, !hasPermissionPrompt
     │                                                          │
     └──────────────(abort / hold / retry)◀─────────────────────┴──(all clear)──▶ Write + Enter
```

### 3.5 Two-Stage Filesystem Containment & Kernel Open Contract

**Evidence:** `jag_node_0b181de6...` (`src/main/fs.ts`), `jag_node_03b2016d...` (`src/core/guardedFile.ts`), `jag_node_050397c3...` (`src/core/host.ts`).

| Stage | Mechanism | Security Guarantee |
|---|---|---|
| **Stage 1: Lexical Guard** | `path.relative(absRoot, absPath)` | Rejects any path starting with `..`, equal to `..`, or crossing drives (`path.isAbsolute(rel)`). |
| **Stage 2: Canonical Ancestor Walk** | `realpath(root)` + deepest-existing-ancestor `realpath` walk, re-attaching non-existent creation tail | Re-verifies `relative(realRoot, canonicalTarget)` after resolving all symlinks/junctions in existing parent directories. |
| **Stage 3: Component `lstat` Walk** | `hasSymlinkComponent` walking every path segment | Rejects any symlink segment—specifically blocking dangling symlinks prior to file creation. |
| **Stage 4: Kernel Open Guard** | `open(target, O_RDONLY \| O_NOFOLLOW \| O_NONBLOCK)` + `fstatSync(fd).isFile()` | Eliminates TOCTOU symlink swaps between path check and read, and prevents main-thread blocking on FIFOs/named pipes. |

---

## 4. Q2 — Multi-Agent Workspace Bus

**Evidence Basis:** `ev_e080057af3b191c06c84b489a4070d842bb8a32b6b3e174df7fb5afd4e62feb4`, `ev_94387280c41a548021c2cf00496f1e059ca0084df3d70b98fff1dbedd514dd3a`, `ev_db32d3446212a7fa1dba3e6abbef68de92df6feb03152858abaabe470babac35`, `ev_70f16494127072e98a259927772fd75a40ce1f7172239737f3446f49ed6fc545`, `ev_38dd2470a1db03aa73131a9df8a45cd852e2314bcf53b61747dd0c0ee2af52e1`, `ev_04ce0bf0ff61f7fe6f641d25468400f69ca0411dd3e8d87fba8c4a714329fb42` (`jatr_e2a8837e...`), plus `jag_node_015a29c5...`, `jag_node_bcbed034...`, `jag_node_0841f9f9...`, `jag_node_b3d8882f...`, `jag_node_02152d0d...`, `jag_node_0e2e0055...`, `jag_node_04af331b...`, `jag_node_0145a390...`, `jag_node_0616ffe8...`, `jag_node_0037ba13...`, `jag_node_02c44e75...`, `jag_node_034cff36...`, `jag_node_0d54050e...`.

### 4.1 On-Disk Coordination Topology & Durable SQLite Store

**Shared Bus Files (`<busRoot>/`):**
- `registry.json` (`jag_node_02152d0d...`): Agent identities, status (`idle | working | blocked | gone`), `sessionId`, `sessionHistory`, `refusedSessions`, `onHold`, `archived`, `stopped`, `quickExits`, `restoreHold`.
- `tasks.json` (`jag_node_bcbed034...`): Canonical JSON task ledger with statuses (`todo | doing | blocked | done`), `dependsOn`, `humanQA`, `slack`, and `webhook` capability SHA-256 hash.
- `board.md`: Shared human-readable blackboard.
- `log.jsonl` & `cost-ledger.jsonl`: Append-only event and deduplicated cost ledgers.
- Per-agent directory (`agents/<agentId>/`): `identity.md`, `memory.md`, `cursor.json`, `inbox/` (pending + `inbox/.done/` archived), `outbox/` (outgoing + `outbox/.sent/`).

**Durable App Store (`<userData>/harness.db`, `jag_node_b3d8882f...`, `jag_node_e9c32e18...`):**
- SQLite engine configured with `journal_mode = WAL`, `synchronous = NORMAL`, `busy_timeout = 5000`, and `PRAGMA user_version` schema migrations.
- Stores persistent `kv` configuration entries and bounded `command_history` records separately from the workspace coordination files.

### 4.2 Non-Destructive Task Ledger Merge Contract

**Evidence:** `ev_e080057a...`, `ev_04ce0bf0...`, `jag_node_034cff36...`.

```ts
// Clean-Room Task Ledger Persistence Contract (Q2)
export interface TaskLedgerPersistenceContract<TRecord extends { id: string }> {
  /**
   * Preserves unknown on-disk fields per matching `id` while honoring
   * explicit incoming values (including explicit `null` to clear a key)
   * and preserving deletion semantics for omitted cards.
   */
  mergeTaskLedger(existing: readonly TRecord[], incoming: readonly TRecord[]): TRecord[];

  /**
   * Applies partial patches in place to raw ledger entries without
   * coercing unparsed field types.
   */
  applyTaskPatches(
    rawLedger: TRecord[],
    patches: ReadonlyArray<{ id: string; fields: Record<string, unknown> }>,
  ): TRecord[];
}
```

- **Invariants:**
  1. Concurrent UI and agent updates never strip unrecognized domain keys written by newer agents or integrations.
  2. An explicit `null` field in `incoming` deletes/clears that key; omitting a task `id` from `incoming` preserves deletion semantics.
  3. In-place patching (`patchTaskInLedger` / `applyTaskPatches`) preserves raw JSON field types without normalizing unknown properties.

### 4.3 Single-Writer Off-Thread Git Commit Queue State Machine

**Evidence:** `jag_node_015a29c5...` (`src/main/hiveCommitQueue.ts`), `jag_node_0145a390...` (`src/core/gitSafe.ts`), `jag_node_0037ba13...`.

Agents write only workspace files; the Main process executes all Git operations on a **single serialized asynchronous queue** using a sanitized Git child environment (`gitSafe.ts`).

```text
  [IDLE] ──(markDirty / event)──▶ [IMMEDIATE_SCAN] (if outside 5-min window)
     ▲                                  │
     │                                  ▼
     │                         git status --porcelain
     │                          (start/quit disable untracked cache)
     │                            │               │
     │                       (clean)          (dirty)
     │                            │               ▼
     │                            │      [STAGE & COMMIT]
     │                            │       • step timeout: GIT_STEP_TIMEOUT_MS = 8,000 ms
     │                            │       • gc.auto = 0 during commit
     │                            │       • index.lock retry: LOCK_TRIES = 5 (between steps only)
     │                            │       • batch body capped at BODY_LINES = 20
     │                            │         │               │
     │                            │     (success)     (timeout / lock exhaustion)
     │                            │         │               ▼
     │                            │         │      Prepend batch back to queue head
     │                            │         ▼
     └────(quit: skip GC)─────────┴────▶ [DEFERRED_GC] (GIT_GC_TIMEOUT_MS = 30 min)
                                            │
  Subsequent mutations inside HIVE_COMMIT_WINDOW_MS (5 min) coalesce into next batch.
```

| Parameter / Step | Verified Value / Behavior |
|---|---|
| **`HIVE_COMMIT_WINDOW_MS`** | `300,000 ms` (`5 min`) batch coalescing window after an immediate quiet-time scan; up to `BODY_LINES = 20` summary lines per commit. |
| **`GIT_STEP_TIMEOUT_MS`** | `8,000 ms` strict timeout per `status` / `add` / `commit` step. |
| **`LOCK_TRIES`** | `5` retries on `index.lock` collisions; stale locks cleared **only between worker steps**, never mid-command. On exhaustion/timeout, the batch is prepended back to the queue to preserve chronological order. |
| **Process-Tree Teardown** | `QUIT_DRAIN_MS = 5,000 ms`, `FLUSH_MS = 10,000 ms`, `GIT_KILL_GRACE_MS = 2,000 ms`. Sends `SIGTERM` to detached process group (POSIX) or `taskkill /T /F` (Windows), waits grace period before `SIGKILL`, polling `groupAlive` every `50 ms` until empty. |
| **`GIT_GC_TIMEOUT_MS`** | `1,800,000 ms` (`30 min`) deferred post-commit GC (`gc.auto=0` during commit steps); skipped entirely on application quit. |

### 4.4 Isolated Worktree Fate & Corruption Quarantine State Machines

**Evidence:** `jag_node_0616ffe8...`, `jag_node_0d54050e...`, `jag_node_0e2e0055...` (`src/main/damagedFile.ts`).

#### A. Worktree Finalization (`finalizeAgentWorktree`)

```text
  finalizeAgentWorktree(worktreePath, reason)
     │
     ├──[fateWithoutGit(reason) === 'keep' (e.g. restart / revive)]
     │      └──▶ KEEP untouched (do NOT unlink shared node_modules)
     │
     └──[otherwise]──▶ Unlink shared node_modules links first
                          │
                          ▼
                       worktreeHasUnintegratedWork()
                          ├──[dirty === true OR dirtyKnown === false]──▶ KEEP + re-link dependencies
                          └──[dirty === false AND dirtyKnown === true]─▶ SAFE REMOVE
```

#### B. Corruption Quarantine (`DamagedFiles`, `jag_node_0e2e0055...`)

```text
  readAndValidate(path, schema)
     ├──[EBUSY / EMFILE]──▶ Retry up to UNREADABLE_RETRIES = 3 (50 ms interval, NO backup)
     ├──[Valid JSON + Schema]
     │      ├──[Previously quarantined]──▶ Auto-resume automated writes + clear issue banner
     │      └──[Clean]───────────────────▶ Proceed normally
     └──[Parse error OR Schema mismatch (object / tasks / registry)]
            └──▶ Quarantine:
                  1. Preserve corrupt file in place untouched
                  2. Write ONE backup `<name>.damaged-YYYY-MM-DD-HHMM...` (`wx` exclusive flag) per spell
                  3. Pause automated writes to path
                  4. Surface `integrity:issues` banner
```

---

## 5. Q3 — Orchestrator Delegation & Approval Mechanics

**Evidence Basis:** `ev_baef9327fbccda16a21a09e5366376b30154bb4fc6e570d25e33f10780c70cd3`, `ev_38105db7b62317a9529e4b8cc8dd8effc2467f10c9fb943f3fbe948c47a99f1f`, `ev_2efd1d281ad6ef1ed036bb7618531306b62721d21ceade8289de40903e56d914`, `ev_9bb309c3f8f3e948f23cafaad92b4670c2d7b35452d67fe683379c5a44196811`, `ev_08d41006302f93ffeb55684389d3c1768d6d9c013cc36e11f5c76a924e348ae8` (`jatr_f8abae12...`), plus `jag_node_02f5d112...`, `jag_node_0cec59f6...`, `jag_node_044d4b57...`, `jag_node_07a8faed...`, `jag_node_0cf385cc...`, `jag_node_11377541...`, `jag_node_879c437f...`, `jag_node_b8411d33...`, `jag_node_16834474...`, `jag_node_899c6e09...`, `jag_node_dfecde08...`, `jag_node_06ad32bd...`, `jag_node_8d544d0b...`, `jag_node_00509901...`, `jag_node_15f25a42...`, `jag_node_01f1fdf6...`.

### 5.1 Dual-Transport Lifecycle Hook Bridge

**Evidence:** `jag_node_0cec59f6...` (`HookServer`), `jag_node_11377541...`, `jag_node_879c437f...`, `jag_node_b8411d33...`, `jag_node_0841f9f9...`.

| Transport | Addressing & Authentication | Framing & Resilience Invariants |
|---|---|---|
| **Socket / Named Pipe** | Unix domain socket (`HIVE_SOCK`) / Windows named pipe | Ownership probe (`ping -> { pong, instance }`) verifies live peer before bind; never unlinks another live instance's socket. Retries bind on `BIND_RETRY_MS = [500, 1000, 2000, 4000, 8000]`. `MAX_HOOK_FRAME_BYTES = 256 KB`. |
| **Loopback HTTP** | `127.0.0.1:<ephemeralPort>` | Authenticated via constant-time `crypto.timingSafeEqual` against a per-launch 256-bit random bearer token (`httpToken` passed via `HOOK_TOKEN_ENV`). Remains bound across home-directory switches so live agents never fail open. |

**Supported Hook Event Types (`jag_node_00656caf...`, `jag_node_07a8faed...`):**
- Lifecycle: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop`, `Stop`, `StopFailure`, `SessionEnd`.
- Telemetry / Status: `CostSample`, plus status-line `context_window` and `rate_limits`.

### 5.2 Synchronous `ControlRegistry` Policy Enforcement

**Evidence:** `jag_node_044d4b57...` (`src/main/control.ts`).

```ts
// Clean-Room ControlRegistry State & Decision Contract (Q3)
export interface AgentControlState {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  gatedTools: Set<string>;
  steerQueue: string[]; // Bounded: MAX_PENDING_STEERS = 20 (FIFO), max 10,000 chars each
}

export type HookPolicyDecision =
  | { permissionDecision: 'deny'; reason: string }
  | { additionalContext: string }
  | { continue: false }
  | { continue: true };
```

| Hook Boundary | Synchronous Main-Process Rule (Zero Renderer Round-Trip) |
|---|---|
| **`PreToolUse`** | If `state.paused === true` OR `state.gatedTools.has(toolName)`, immediately return `{ permissionDecision: 'deny' }`. |
| **`UserPromptSubmit` / `PostToolUse`** | Dequeue oldest steering directive from `steerQueue` and return `{ additionalContext }`. If the socket write fails, push the directive back to the front of `steerQueue`. |
| **Any Hook Boundary (`halted === true`)** | Immediately return `{ continue: false }` to trigger clean agent turn termination without killing the underlying PTY. |

### 5.3 Main-Process `WorkerWakeWatchdog` & `WakeFiling` State Machine

**Evidence:** `jag_node_07a8faed...` (`workerWake.ts`), `jag_node_0cf385cc...` (`wakeFiling.ts`), `jag_node_01f1fdf6...`.

**Architectural Rationale:** Chromium throttles/suspends renderer `setInterval` timers when tabs/windows are occluded or minimized; therefore wake scheduling runs inside the Main process (`WorkerWakeWatchdog`), never targeting the orchestrator (`isGod === true`).

#### Wake Preconditions (All Must Hold)
1. Live `ptyId` and non-empty `inboxIds`.
2. `!paused && !halted && !autoDeliveryPaused && !onHold` (where `onHold` indicates a 1:1 human conversation lock).
3. Outside `WORKER_WAKE_BOOT_GRACE_MS` (`35,000 ms` = `35s`).
4. Outside `WORKER_WAKE_HITL_REARM_MS` (`300,000 ms` = `5m`) following a `needsHuman` notification (`permission|approve|confirm|needs your`, explicitly excluding idle-waiting prompts).
5. Zero open `HumanQA` asks on assigned tasks.
6. Outside `WORKER_WAKE_COOLDOWN_MS` (`60,000 ms` = `60s`).
7. **Idle vs. Stall Rule:**
   - *Standard Idle Wake:* Requires `WORKER_WAKE_IDLE_MS` (`12,000 ms` = `12s`) of PTY output silence.
   - *Stall Bypass Exception:* If oldest pending inbox mail has aged `>= WORKER_WAKE_STALL_MS` (`90,000 ms` = `90s`) with zero telemetry or hook turn activity (and no open turn younger than `WORKER_WAKE_OPEN_TURN_MS = 900,000 ms` = `15m`), silence and edge-trigger guards are bypassed.

#### `WakeFiling` Lifecycle (`jag_node_0cf385cc...`)

```text
  [inBox ("stuck")] ──(PtySubmitter succeeds)──▶ [awaiting]
                                                    │
                    ┌───────────────────────────────┴───────────────────────────────┐
                    ▼                                                               ▼
      (Stop / PostInvocation OR                                       (Turn ends with unconfirmed
       WAKE_QUIET_MS = 12s quiescence                                  proof / delivery failure)
       AND wake provably consumed:                                                  │
       `submitted` OR UserPromptSubmit `promptTail`)                                ▼
                    │                                                    [doubt] / [dropped]
                    ▼                                                    (surfaced to operator;
        Move inbox file to `inbox/.done/`                                 NEVER auto-reprinted)
```

### 5.4 Task-Embedded `HumanQA` Schema & 3-Tier Action Approval Gate

**Evidence:** `jag_node_00509901...` (`humanAsk.ts`), `jag_node_15f25a42...` (`openQuestion.ts`), `ev_2efd1d28...` (`realtime:action*`, `jag_node_dfecde08...`, `jag_node_06ad32bd...`, `jag_node_8d544d0b...`).

```ts
// Clean-Room HumanQA & Tiered Action Gate Contracts (Q3)
export interface HumanQAOption {
  label: string;
  detail?: string;
}

export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  dismissedAt?: string;
  from?: string;
  options?: HumanQAOption[];
  recommended?: string;
  multi?: boolean;
  chosen?: string[];
}

export function isOpenHumanQA(cardStatus: string, qa?: HumanQA): boolean {
  return (
    cardStatus !== 'done' &&
    qa !== undefined &&
    typeof qa.q === 'string' &&
    !(typeof qa.a === 'string' && qa.a.trim().length > 0) &&
    !(typeof qa.dismissedAt === 'string' && qa.dismissedAt.trim().length > 0)
  );
}
```

| Approval Tier | Covered Actions | Enforcement Semantics |
|---|---|---|
| **Tier 1: Soft** | `create_task`, `assign_task`, `update_task`, `pause`, `resume`, `auto_delivery`, `gate_tool` | Reversible local mutations; execute immediately upon validated request. |
| **Tier 2: Confirm** | `kill`, `halt`, `archive`, `clear_context`, `delete_task`, `ping`, `dispatch`, `steer`, `create_schedule`, `edit_schedule`, `spawn`, gated `update_setting` | Two-step flow (`realtime:action` -> `realtime:action:confirm` / `cancel`) requiring an explicit action-specific confirmation token (never bare `"yes"`). |
| **Tier 3: Hard Allowlist** | Orchestrator (`isGod`) termination/pause/halt; all-agent bulk destructive operations | Unconditionally forbidden at Main-process gate regardless of client payload. |

---

## 6. Q4 — Deterministic Office Simulation Loop

**Evidence Basis:** `ev_c485eaccada506a99d7a2dc5fbd78f7e0adc612dfa7a9670d8f478ee6f91d6a6`, `ev_012975d84558343851d25e6f85d9d14f1f62944888776d0cf6507ea107ee5e76`, `ev_dc6e94a6ccf5699b193a747be777a16b9af8a4e43fbfe60d1aab1a3556ee54b2`, `ev_37ac9d40b65429f27b2fe888e5621cc28cc208e9b0e8f7a6bb408933e1ed07d5`, `ev_5ba12c63195317c79ae20ddce52e7d10b47a520987b694986b37b7fa8fc1f3b0` (`jatr_0fb494bb...`), `ev_39797055620569f4929478edfefc6edb053a79aa86808d320308778e6d16f921` (`jatr_a5cd49ff...`), plus `jag_node_0d0bb1bd...`, `jag_node_18ea2337...`, `jag_node_037b0fcc...`, `jag_node_08a3a131...`, `jag_node_0d22d232...`, `jag_node_1e58845e...`, `jag_node_00656caf...`, `jag_node_2d903112...`, `jag_node_0ae1f1bd...`.

### 6.1 Zero-LLM-Token State-to-Visual Mapping

Every visual state, animation, status glyph, desk glow, and bubble updates **deterministically client-side** from agent lifecycle fields (`status`, `action`, `carrying`, `isGod`) and `BreakerState` (which **takes precedence** over hook status when armed), consuming **zero LLM tokens**:

| Agent Status | Seat / Movement Target | `CharacterAnimation` | `StatusGlyph` | Desk Glow / Thought Bubble |
|---|---|---|---|---|
| `working` / `thinking` | Seated at claimed desk (`GOD_SEAT = 0` for orchestrator) | `type` / `read` (seated) | `none` | Desk glow ON + active `action` & `carrying` tool icon |
| `waiting` | Seated at desk (never sent to entrance door) | seated idle | `none` | Desk glow OFF + waiting label |
| `blocked` | Walks via pathfinder to `waitTile` near entrance (orchestrator remains seated) | `walk` → `idle` | `blocked` | Needs-human prompt label |
| `compacting` | Seated at desk | seated | `compacting` | Desk glow ON + compacting label |
| `looping` *(breaker override)* | Holds current position | `idle` | `looping` | Desk glow OFF + looping warning label |
| `success` | Roams floor (orchestrator remains seated); triggers cheer + confetti if busy stretch `>= 60,000 ms` (`CHEER_MIN_BUSY_MS`) | `walk` / `idle` | `success` | Cheer line (if qualified) or hidden |
| `idle` | Enters 30s/30s roam/rest loop, café break, or errand (orchestrator remains seated) | `walk` / `idle` | `none` | Idle / ambient quip / boss-aura quip |
| `ghost` | Base alpha `0.5`, stationary | `idle` | `none` | Hidden |

### 6.2 4-Directional BFS Pathfinding & Frame-Rate-Independent Movement

- **Grid Pathfinder (`findPath(map, start, goal)`):** Executes 4-directional orthogonal Breadth-First Search over the tile walkability matrix.
- **Pixel Budget Contract (`advanceAlongPath`):** Consumes a continuous per-frame displacement budget (`SPEED * dt`, where `SPEED = 48 px/s`), carrying sub-frame remainder distance across reached waypoints so character walking speed remains invariant across frame rates and ticker caps.

### 6.3 Ambient 30s/30s Loop, Coffee Economy & Parabolic Speech-Act Envelopes

| Sub-Loop | Verified Parameters & Behavioral Rules |
|---|---|
| **30s/30s Roam/Rest Loop** | Between tasks, idle workers alternate `IDLE_LINGER_SECONDS = 30` roaming and `DESK_REST_SECONDS = 30` seated at desk. |
| **Café Break & Table Chats** | Up to `4` idle agents concurrently take `8–16 s` café breaks with a `55%` probability of paired table-mate conversations cycling at `2.4 s/line`. |
| **Finite Mug Lifecycle** | Bounded mug pool (`MAX_CUPS`) cycles strictly `sideboard -> machine -> desk -> sink -> sideboard`; mugs held by removed/archived agents are reclaimed immediately. |
| **Completion Cheer** | Transition to `success` after a continuous busy stretch `>= CHEER_MIN_BUSY_MS` (`60,000 ms`) triggers celebration animation and confetti particles. |
| **Parabolic Speech-Act Envelopes (`jag_node_18ea2337...`)** | Routed mail spawns a `14 × 10 px` envelope elevated `FLY_HEIGHT = 22 px` above feet along a quadratic ease-in-out curve with vertical arc `ARC_LIFT = 38 px * sin(π · e)`. Travel velocity `SPEED = 230 px/s`, duration clamped to `[0.8 s, 2.0 s]`, fade-in `0.14 s`, fade-out `0.22 s`, arrival ring burst `0.34 s`. Tinted by speech act (`request`, `query`, `propose`, `inform`, `note`, `agree`, `done`, `refuse`) with coral override when `needsHuman === true`. |

### 6.4 `FLOOR_MAX_FPS = 30` Ceiling & Visibility Ticker Pause State Machine

**Evidence:** `jag_node_08a3a131...` (`floorPause.ts`), `jag_node_0d22d232...`, `jag_node_1e58845e...`.

```text
  floorPaused({ fullscreen, ideOpen, docHidden, windowHidden })
     │
     ├──[ANY flag === true]──▶ PAUSED:
     │                          • Stop app.ticker AND global Pixi Ticker.system
     │                          • Skip 5-second task-board poll
     │                          • On resize/mount while paused:
     │                            drawSettledWhilePaused() snaps camera & renders
     │                            exactly ONE zero-cap frame without restarting tickers
     │
     └──[ALL flags === false]─▶ RUNNING:
                                • Cap render ticker at FLOOR_MAX_FPS = 30
```

---

## 7. Q5 — Runaway Loop & Budget Guardrails

**Evidence Basis:** `ev_f4654256fe403276494744f28ea9e74aaa014df886b6f1de7143982220e339f6`, `ev_c2929b13401a73c97b860ffc105a9f6dc651bdd56b97db01395cc88f191f1eba`, `ev_b158f76c9433fdd21e5a55ded7f3f9d49d1b15af971c962faf2d3942502ab543`, `ev_b7780db7e9f66ead5f3bfe93eaf486fd76ec04c9850a3a4fef1e35e62c2efb98` (`jatr_792a2b35...`), plus `jag_node_177f9f2f...`, `jag_node_0ca7e276...`, `jag_node_0446b356...`, `jag_node_11e7024b...`, `jag_node_12ffea12...`, `jag_node_183d8d9e...`, `jag_node_27bc7bc3...`, `jag_node_08a1d178...`, `jag_node_1dd3c4ed...`, `jag_node_36dcd0ee...`, `jag_node_e7ee3423...`.

### 7.1 4-State `CircuitBreaker` Escalation & Recovery State Machine

**Evidence:** `jag_node_177f9f2f...` (`src/main/breaker.ts`).

```text
  [healthy] ──(trip, max +1/beat)──▶ [steering] ──(trip, max +1/beat)──▶ [constrained] ──(trip AND hardStop === true)──▶ [stopped]
      ▲                                  │                                      │                                            │
      └────(recover, max -1/beat)────────┴──────(recover, max -1/beat)──────────┴───(neither tripping nor holding; or reset)─┘
```

| Breaker Invariant | Verified Rule |
|---|---|
| **`hardStop` Default** | Defaults to `false`, capping automated escalation at `constrained` without terminating the underlying agent process. |
| **Step & Recovery Rate** | Escalates at most **1 level per evaluation beat** on trip; de-escalates **1 level per beat** when neither tripping nor holding. |
| **Notification Resend Cooldown** | `RESEND_COOLDOWN_MS = 600,000 ms` (`10 min`) suppresses duplicate `steer` / `constrain` advisories while still permitting state level transitions; `stop` notifications are never suppressed. |

### 7.2 Multi-Signal Trip Contracts

**Evidence:** `jag_node_177f9f2f...`, `jag_node_27bc7bc3...`, `jag_node_12ffea12...`, `jag_node_183d8d9e...`.

```ts
// Clean-Room Breaker Trip Signal & Token Limit Contracts (Q5)
export type ObservedBreakerState =
  | 'healthy'
  | 'steering'
  | 'constrained'
  | 'stopped';
export type BreakerCause = 'repeat_loop' | 'spend' | 'no_progress' | 'other';

export interface TokenUsageSample {
  agentId: string;
  ts: number;
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number; // Excluded from workTokens
  usd: number;
}

export function computeWorkTokens(s: TokenUsageSample): number {
  return s.input + s.output + s.cacheCreation;
}
```

| Trip Rule | Cause | Exact Mathematical / Behavioral Contract |
|---|---|---|
| **Repeat Tool Loop** | `repeat_loop` | Computes `${toolName}:${sha256(cappedJson(toolInput))}` with every string field capped at `4,096` chars (avoids large-write allocation spikes while preserving prefix discrimination). Trips iff `repeatCount >= repeatedToolLimit` (default `8`) AND `repeatCount > loopJudged`. Holds level for `STALE_EVIDENCE_MS = 300,000 ms` if quiet before resetting. |
| **Error Storm** | `other` | Increments on `api_error` / retry; resets on any distinct tool call. Trips iff `errorCount >= errorStormLimit` (default `5`) AND `errorCount > errorJudged`; holds `300,000 ms` if quiet. |
| **Rolling & Calendar Token Caps** | `spend` | Tracks rolling `5h` and local-calendar `day`, `week` (Monday `00:00`), `month` (1st `00:00`) caps (`MAX_TOKEN_LIMIT = 1e12`) counting **work tokens** (`input + output + cacheCreation`, excluding `cacheRead`). Office-wide overages attribute blame solely to the highest-consuming managed agent. |
| **Per-Agent Token Cap** | `spend` | Trips when cumulative `computeWorkTokens(sample) > agentTokenCaps[agentId]`. |
| **Floor USD Cost Cap** | `spend` | Sums cumulative `usd` across the floor; attributes blame to the single highest spender only when total exceeds `costCapUsd`. |
| **Output Velocity Spike** | `spend` / velocity | Computes `Δoutput / Δmin` where `Δmin = max(sample.ts - lastSample.ts, nowMs - lastSampleAt) / 60_000`; trips above `tokenVelocityPerMin` (default `60,000` out/min). |
| **Compaction Grace Exemption** | *(exemption)* | `PreCompact` sets `compactingUntil = now + 300,000 ms` (`COMPACT_GRACE_MS = 5 min`); `PostCompact` (or `SessionStart` during active compaction) shortens to `now + 90,000 ms` (`POST_COMPACT_GRACE_MS = 90s`), exempting `Δoutput` velocity and `no_progress` trips during compaction bursts. |
| **Debounced No-Progress** | `no_progress` | When `Δoutput > 0` (outside compaction grace), requires `NO_PROGRESS_BEATS = 2` consecutive beats (within `PROGRESS_TOOL_WINDOW_MS = 300,000 ms`) where **all four** progress signals are absent: coordination `progressing`, `lastDistinctToolAt`, workspace file mtime `lastWorkAt`, and `lastUserPromptAt`. |

### 7.3 PII-Free Loopback OTLP Collector & Cost Ledger Deduplication

**Evidence:** `jag_node_0ca7e276...` (`telemetry.ts`), `jag_node_0446b356...` (`transcript.ts`), `ev_b158f76c...`.

- **OTLP/HTTP Receiver:** Binds strictly to `127.0.0.1:<ephemeralPort>` with `MAX_BODY_BYTES = 8 MB`. Allowlists strictly PII-free fields into cumulative `AgentUsageSample` records and a bounded `SPAN_RING_CAP = 200` `ToolSpan` ring buffer per agent (explicitly stripping user email, account ID, and org ID).
- **Fallback & Deduplication:** `StubUsageProvider` reads local session transcripts when OTLP telemetry is unavailable; `appendCostLedger` deduplicates consecutive identical cumulative snapshots to prevent idle-beat log bloat.

### 7.4 PID + Start-Time + Command Orphan Reaping

**Evidence:** `jag_node_11e7024b...` (`staleAgents.ts`).

1. **Delayed Identity Capture:** Records `{ id, pid, startedAt, command }` asynchronously `IDENTITY_DELAY_MS = 1,500 ms` after spawn so the `node-pty` helper has finished `exec`ing the target agent binary.
2. **Startup Survivor Probe:** Executes a single async `ps -o pid=,lstart=,comm=` probe bounded by `PS_TIMEOUT_MS = 2,000 ms`, terminating survivors **only** when both `startedAt` and `command` match (`isSameProcess`).
3. **Platform Caveat (`win32`):** In the inspected reference, `readIdentities` returns an empty map on `win32` so no Windows process is ever killed without identity proof. **Requirement for Bhaaratxa Workforce:** Windows builds MUST query process creation timestamp and executable path via Win32/CIM (`Get-CimInstance Win32_Process` / native Win32 handle) before orphan termination.

---

## 8. REA Coverage Boundaries, Residual Unknowns & Clean-Room Translation Notes

### 8.1 REA Static Coverage Caveats (7 Verified Boundaries)

1. **Selected-Scope Partitioning:** Each analysis batch (`Q1`–`Q5`) inspected 32–38 core files (`172` files across all batches), leaving `1,779`–`1,785` inventoried files unselected per batch (`application.status: "partial"`). Cross-batch dataflows through unselected modules remain `unavailable_facts` in single-batch views.
2. **Semantic Graph Node Ceilings (Q1):** Q1 (`ev_52d2d199...` / `ev_1e700684...`) reached `100,392` visited AST nodes, hitting REA's `semantic_graph_file_node_ceiling (20,000)` and `semantic_graph_node_ceiling (100,000)` (`semantic.truncated: true`, `31,445` semantic unknowns). Batches `Q2`–`Q5` remained below ceilings (`semantic.truncated: false`, `18,803`–`25,387` semantic unknowns from unselected imports/dynamic expressions).
3. **Unresolved Dynamic IPC Expressions (7):** REA detected 7 `dynamic_channel_operations` in `src/preload/index.ts` (`pty:*:${id}`); by REA design, dynamic template channels are never speculatively paired by text similarity.
4. **Unpaired Literal Renderer Transmissions (12 in Q1):** 12 renderer `invoke` calls in Q1 lacked handlers inside Q1's 34-file slice; 5 (`realtime:*`) were reconciled in Q3 (`ev_2efd1d28...`), and 7 live in unselected main modules.
5. **Cross-Batch `trace_application_feature` `no-match` Traces (6):** Six trace invocations (`ev_c671...`, `ev_f980...`, `ev_869d...`, `ev_c2ac...`, `ev_0325...`, `ev_d915...`) returned `no-match` (`matched_seeds: 0`) because their IPC seed channels (`hive:send`, `hive:wake`, `control:pause`, `control:breakerState`, `telemetry:usage`) reside in Q1 entry files rather than Q2/Q3/Q5.
6. **Preload Export Enumeration & WebPreferences Spread:** `cth` (`jag_node_c4ea91be...`) resolved as `api_status: "dynamic"`, `exposed_api_members: 0` because its API object is built outside the literal `exposeInMainWorld` call; `webPreferences` (`jag_node_726b858e...`) reports literal flags while dynamic partition spreads resolve as `dynamic`.
7. **Static Inert Parsing:** REA analyzed TypeScript/JavaScript inertly without executing runtime Electron defaults or OS-conditional branches; conditional runtime invariants (such as the `win32` no-op in `staleAgents.ts`) were verified via clean-room behavioral contract inspection.

### 8.2 Architectural Deltas Adopted in `docs/BHAARATXA_ARCHITECTURE.md`

Bhaaratxa Workforce preserves every security, safety, and determinism guarantee proven in Sections 3–7 while introducing proprietary architectural upgrades documented in `docs/BHAARATXA_ARCHITECTURE.md`:

| Subsystem | Reference Behavior (`REA_EVIDENCE_SPEC.md`) | Bhaaratxa Workforce Upgrade (`BHAARATXA_ARCHITECTURE.md`) |
|---|---|---|
| **Pathfinding (`studio/pathfinding.ts`)** | 4-directional orthogonal BFS on uniform walkability grid (`48 px/s`). | **A* binary-heap pathfinder** with octile/Manhattan heuristic, weighted floor traversal (`1.0` walkways, `1.5` lounge rugs, `Infinity` obstacles/occupied chairs), and collinear waypoint smoothing. |
| **Office Art & Zones (`studio/proceduralArt.ts`)** | External sprite/tile assets and legacy floor layout. | **100% procedural PixiJS v8 / Canvas 2D geometry** (zero external sprite sheets), `32 × 20` 5-zone Bhaaratxa layout (Command Suite, Engineering Pods, QA Test Lab, Security & Review Desk, Chai & Arcade Break Lounge), 3 themes (`Bhaaratxa Modern Tech`, `Cyber SOC`, `Minimal List`). |
| **Execution Runtime (`main/runtime/`)** | External CLI PTY execution + hook server (`HIVE_SOCK` / loopback HTTP). | **Dual Execution Engine (`UnifiedAgentRuntime`)**: *Mode A* (`NativeApiRunner` direct HTTPS streaming + 8 sandboxed tools) + *Mode B* (`OpenCodePtyRunner` ConPTY + auto-wired loopback SSE hook server on `127.0.0.1:4920`), unified via `AgentActivityEvent`. |
| **Bus & Git Coalescing (`main/bus/`)** | `<harnessHome>/hive/` + separate SQLite `harness.db` + `5 min` Git commit batching window (`8s` step timeout, `5` lock retries). | **`.bhaaratxa/` self-contained bus** (`board.json`, derived write-only `board.md`, `roster.json`, `events.jsonl`, `memory/`, `agents/<id>/`) with **`750 ms` / `3,000 ms` max-wait** Git commit coalesce (`15s` timeout), mtime-aware `index.lock` recovery (`30s` threshold), and Git `HEAD` corrupt JSON recovery. |
| **Circuit Breaker (`main/bus/circuitBreaker.ts`)** | `breaker.ts`: repeat-tool default `8`, error storm default `5`, debounced no-progress `2` beats (`5m` window), `10m` notification resend cooldown, `hardStop` defaults `false`. | **Tighter Direct-Loop Tuning**: repeat-tool `>= 4` (`steering`) / `>= 6` (`constrained`), error storm `>= 4`, no-progress `>= 5` consecutive zero-edit/zero-bus turns, `15s` steer cooldown, `85%` token/USD warn + `100%` hard cap (`stopped` manual-reset). |
| **Windows Hardening (`security/`, `pty/`)** | `.cmd` shim bypass for `node`/`bun`/`deno`; `win32` orphan reaping no-op. | Explicit Win32 `CON`/`NUL`/`COM`/`LPT`/UNC rejection + `EPERM`/`EBUSY` 6-step backoff atomic `rename` retries (`atomicFs.ts`), `openCodeBinary.ts` POSIX `#!/bin/sh` shim filtering + `.cmd -> .exe` extraction, and mandatory Win32/CIM process-creation identity verification for orphan cleanup. |
| **Commercial Licensing (`shared/licensing.ts`)** | Unlicensed / open local tooling. | **Hybrid offline-first Ed25519 signed license envelope** + optional 14-day cloud lease, fail-closed to `starter` (`maxAgents: 3`) enforced at Main-process boundaries. |
