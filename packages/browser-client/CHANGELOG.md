# @rrweb/browser-client

## 2.4.2

### Patch Changes

- Updated dependencies [[`95a30c1`](https://github.com/rrweb-io/rrweb/commit/95a30c1d74bfe50082cfae9fa1c1e15a9948a49f), [`1c018e6`](https://github.com/rrweb-io/rrweb/commit/1c018e652a41fdb8232e7d8c2e8e35d2981e9422)]:
  - @rrweb/record@2.4.2
  - rrweb@2.4.2
  - @rrweb/types@2.4.2
  - @rrweb/utils@2.4.2
  - @rrweb/rrweb-plugin-sequential-id-record@2.4.2

## 2.4.1

### Patch Changes

- Updated dependencies [[`8a0c07d`](https://github.com/rrweb-io/rrweb/commit/8a0c07d611abe765f560b7d7c0e0bcb3966fb706), [`b54d246`](https://github.com/rrweb-io/rrweb/commit/b54d2467068cb99bdc25d53e79f0d035e2cadb00), [`ec5822d`](https://github.com/rrweb-io/rrweb/commit/ec5822dada059cef9826c0665e2d0bb46d30de59)]:
  - rrweb@2.4.1
  - @rrweb/record@2.4.1
  - @rrweb/types@2.4.1
  - @rrweb/utils@2.4.1
  - @rrweb/rrweb-plugin-sequential-id-record@2.4.1

## 2.4.0

### Patch Changes

- [#1861](https://github.com/rrweb-io/rrweb/pull/1861) [`046e9fe`](https://github.com/rrweb-io/rrweb/commit/046e9fe9c51adbca234a06682b318bf4ad7de50b) Thanks [@Juice10](https://github.com/Juice10)! - Number each uploaded event with a per-recording `sequenceId`, so the server can order events that share a timestamp or arrive late.

- Updated dependencies [[`b03cd72`](https://github.com/rrweb-io/rrweb/commit/b03cd728d6cd7b46a28ad7ab2ddaf9812598dbab), [`0aed888`](https://github.com/rrweb-io/rrweb/commit/0aed888e9dbcfdce445f3e308ab439cf8824774d), [`d9a4af9`](https://github.com/rrweb-io/rrweb/commit/d9a4af90496ac6f3f80f39068ac7bb41d2581873), [`2c98c6a`](https://github.com/rrweb-io/rrweb/commit/2c98c6ac6257027729b80ed7e268bf29d1ded183), [`046e9fe`](https://github.com/rrweb-io/rrweb/commit/046e9fe9c51adbca234a06682b318bf4ad7de50b), [`cec2643`](https://github.com/rrweb-io/rrweb/commit/cec2643a89b7a319f3c0456f084199e06492ca3b), [`ccaf702`](https://github.com/rrweb-io/rrweb/commit/ccaf7025eb2bfda9dfac6a64e0e429bdc629ddae), [`5acaf52`](https://github.com/rrweb-io/rrweb/commit/5acaf528d454d91019c96fc95284b74463010939), [`15f2a02`](https://github.com/rrweb-io/rrweb/commit/15f2a02c452ad121570e6624d70e983bc21a6155)]:
  - rrweb@2.4.0
  - @rrweb/record@2.4.0
  - @rrweb/rrweb-plugin-sequential-id-record@2.4.0
  - @rrweb/utils@2.4.0
  - @rrweb/types@2.4.0

## 2.3.1

### Patch Changes

- [#2016](https://github.com/rrweb-io/rrweb/pull/2016) [`b91b66c`](https://github.com/rrweb-io/rrweb/commit/b91b66cc2704047417eeabced1cc84072ed294b2) Thanks [@eoghanmurray](https://github.com/eoghanmurray)! - Resume sending over the WebSocket after it reconnects, keep the fallback POST timer running for the life of the connection, keep events when a fallback POST fails at the network level, keep in-flight fallback POSTs from leaking events between recordings across stop()/start(), flush queued events (and the close event) under the current recording id on stop() instead of discarding them, and keep the fallback POSTing later events when an earlier POST never answers

- Updated dependencies []:
  - rrweb@2.3.1
  - @rrweb/record@2.3.1
  - @rrweb/types@2.3.1
  - @rrweb/utils@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies [[`41a9117`](https://github.com/rrweb-io/rrweb/commit/41a9117f397125e0614c25c3ef7149634c419b5b), [`41a9117`](https://github.com/rrweb-io/rrweb/commit/41a9117f397125e0614c25c3ef7149634c419b5b), [`9b9b9dd`](https://github.com/rrweb-io/rrweb/commit/9b9b9dd868ed369c2718d6cf581fa1abf7f0d63f)]:
  - rrweb@2.3.0
  - @rrweb/record@2.3.0
  - @rrweb/types@2.3.0
  - @rrweb/utils@2.3.0

## 2.2.2

### Patch Changes

- Updated dependencies []:
  - rrweb@2.2.2
  - @rrweb/record@2.2.2
  - @rrweb/types@2.2.2
  - @rrweb/utils@2.2.2

## 2.2.1

### Patch Changes

- Updated dependencies [[`f2cfd83`](https://github.com/rrweb-io/rrweb/commit/f2cfd8326756f6e2790d9739c4dd3e853702ef68), [`339683f`](https://github.com/rrweb-io/rrweb/commit/339683f34bf2dd5df2e7cc18fe59fb924b65661b), [`031ef19`](https://github.com/rrweb-io/rrweb/commit/031ef19a124704eb474066c6c064fdeb67deb90c), [`2bc4f89`](https://github.com/rrweb-io/rrweb/commit/2bc4f89beb7f99a987817703031e3a15c75d0c10)]:
  - @rrweb/record@2.2.1
  - rrweb@2.2.1
  - @rrweb/utils@2.2.1
  - @rrweb/types@2.2.1

## 2.2.0

### Minor Changes

- [#1928](https://github.com/rrweb-io/rrweb/pull/1928) [`9b9a1ff`](https://github.com/rrweb-io/rrweb/commit/9b9a1ff30dd281d00317b0fbece3dbd90a9e0a80) Thanks [@Juice10](https://github.com/Juice10)! - Expose `addAnnotation()` through named and default exports. Calls record annotations immediately during an active session or queue them with their call-time timestamp until the recorder is ready, including calls immediately after `start()` while the document is still loading.

### Patch Changes

- [#1928](https://github.com/rrweb-io/rrweb/pull/1928) [`9b9a1ff`](https://github.com/rrweb-io/rrweb/commit/9b9a1ff30dd281d00317b0fbece3dbd90a9e0a80) Thanks [@Juice10](https://github.com/Juice10)! - Deliver queued custom events and annotations through the configured `emit` callback when the recorder is ready, preserving their original call-time timestamps. Previously, queued events bypassed the callback and were sent only to the server.

  Queue custom events added while the document is still loading instead of calling the recorder before it is ready and throwing an error.

- Updated dependencies [[`9b9a1ff`](https://github.com/rrweb-io/rrweb/commit/9b9a1ff30dd281d00317b0fbece3dbd90a9e0a80), [`235ae85`](https://github.com/rrweb-io/rrweb/commit/235ae85e501bae64db7a46b2a773b8390737822c), [`009b2dd`](https://github.com/rrweb-io/rrweb/commit/009b2dd4971ea575bd481f1f591822d319ab078b), [`009b2dd`](https://github.com/rrweb-io/rrweb/commit/009b2dd4971ea575bd481f1f591822d319ab078b)]:
  - rrweb@2.2.0
  - @rrweb/types@2.2.0
  - @rrweb/record@2.2.0
  - @rrweb/utils@2.2.0

## 2.1.7

### Patch Changes

- Updated dependencies [[`c6724f5`](https://github.com/rrweb-io/rrweb/commit/c6724f5f65beff1a8d5f925d4c8b8d7be4943804), [`c6724f5`](https://github.com/rrweb-io/rrweb/commit/c6724f5f65beff1a8d5f925d4c8b8d7be4943804)]:
  - rrweb@2.1.7
  - @rrweb/record@2.1.7
  - @rrweb/types@2.1.7
  - @rrweb/utils@2.1.7

## 2.1.6

### Patch Changes

- [#1946](https://github.com/rrweb-io/rrweb/pull/1946) [`2aad394`](https://github.com/rrweb-io/rrweb/commit/2aad394fe4de86438ed6e59592f0aeab3646f762) Thanks [@eoghanmurray](https://github.com/eoghanmurray)! - Preserve event order when an HTTP fallback upload fails. The failed batch is now re-queued at the front of the buffer, ahead of events that were recorded while the request was in flight, instead of being appended to the back and arriving out of order.

- [#1943](https://github.com/rrweb-io/rrweb/pull/1943) [`a5dbd21`](https://github.com/rrweb-io/rrweb/commit/a5dbd218b750b02ed3c96573d5abe79d6ef4636c) Thanks [@Juice10](https://github.com/Juice10)! - Fix HTTP fallback uploads resending earlier successful batches when flushing a large event buffer. Failed uploads now requeue only their own batch.

- Updated dependencies []:
  - rrweb@2.1.6
  - @rrweb/record@2.1.6
  - @rrweb/types@2.1.6
  - @rrweb/utils@2.1.6

## 2.1.5

### Patch Changes

- Updated dependencies [[`5869344`](https://github.com/rrweb-io/rrweb/commit/5869344a16ec04873c2a0bef3ced0be9c906fcbb), [`5869344`](https://github.com/rrweb-io/rrweb/commit/5869344a16ec04873c2a0bef3ced0be9c906fcbb)]:
  - rrweb@2.1.5
  - @rrweb/record@2.1.5
  - @rrweb/types@2.1.5
  - @rrweb/utils@2.1.5

## 2.1.4

### Patch Changes

- Updated dependencies []:
  - rrweb@2.1.4
  - @rrweb/record@2.1.4
  - @rrweb/types@2.1.4
  - @rrweb/utils@2.1.4

## 2.1.3

### Patch Changes

- Updated dependencies [[`7b10fba`](https://github.com/rrweb-io/rrweb/commit/7b10fba6f9736acd89b60d26974eeeb7d7874597)]:
  - rrweb@2.1.3
  - @rrweb/record@2.1.3
  - @rrweb/types@2.1.3
  - @rrweb/utils@2.1.3

## 2.1.2

### Patch Changes

- Updated dependencies [[`956fc48`](https://github.com/rrweb-io/rrweb/commit/956fc48e4c7624d343dd456b4498563b1f6f90bb), [`129a805`](https://github.com/rrweb-io/rrweb/commit/129a8052364f062f134bbe717c7ee3be6105e808)]:
  - rrweb@2.1.2
  - @rrweb/record@2.1.2
  - @rrweb/types@2.1.2
  - @rrweb/utils@2.1.2

## 2.1.1

### Patch Changes

- Updated dependencies []:
  - rrweb@2.1.1
  - @rrweb/record@2.1.1
  - @rrweb/types@2.1.1
  - @rrweb/utils@2.1.1

## 2.1.0

### Patch Changes

- [#1885](https://github.com/rrweb-io/rrweb/pull/1885) [`4e501fd`](https://github.com/rrweb-io/rrweb/commit/4e501fdc7fb54c93f644e037b05225ae70471b4a) Thanks [@kevinvandijk](https://github.com/kevinvandijk)! - Make autostart and includePii attributes optional on initialization

- [#1884](https://github.com/rrweb-io/rrweb/pull/1884) [`907f744`](https://github.com/rrweb-io/rrweb/commit/907f744246f70476008d6a8ad7ef2c456a3d2db8) Thanks [@kevinvandijk](https://github.com/kevinvandijk)! - Add compatibility for importing browser-client in projects which use SSR

- Updated dependencies [[`b08a06f`](https://github.com/rrweb-io/rrweb/commit/b08a06f8f5445e7779fe0744d301a7ceb8d857c3), [`7f0f75f`](https://github.com/rrweb-io/rrweb/commit/7f0f75f14d96fc7043ab6cfb52dfe8bbb73b499e), [`6fe4fed`](https://github.com/rrweb-io/rrweb/commit/6fe4fed0fdce46b0562a0770a056f77e326bed79)]:
  - @rrweb/record@2.1.0
  - rrweb@2.1.0
  - @rrweb/types@2.1.0
  - @rrweb/utils@2.1.0

## 2.0.1

### Patch Changes

- Updated dependencies [[`5f52d63`](https://github.com/rrweb-io/rrweb/commit/5f52d63636b3246bd5b6ba99a93cba41c5d981cb)]:
  - rrweb@2.0.1
  - @rrweb/utils@2.0.1
  - @rrweb/record@2.0.1
  - @rrweb/types@2.0.1

## 2.0.0

### Patch Changes

- [#1840](https://github.com/rrweb-io/rrweb/pull/1840) [`6db8f71`](https://github.com/rrweb-io/rrweb/commit/6db8f71033ec289e4550f76b4864b94c118d9ea5) Thanks [@Juice10](https://github.com/Juice10)! - Add the rrweb browser client package and move `nowTimestamp` into `@rrweb/utils` so the client can avoid importing through `rrweb/utils`.

- Updated dependencies [[`6db8f71`](https://github.com/rrweb-io/rrweb/commit/6db8f71033ec289e4550f76b4864b94c118d9ea5), [`0f0a532`](https://github.com/rrweb-io/rrweb/commit/0f0a532a2ca6b9a71acefcf3af4415beb47db0bb), [`7103625`](https://github.com/rrweb-io/rrweb/commit/7103625b4683cbd75732ee03973e38f573847b1c), [`a2c8a1a`](https://github.com/rrweb-io/rrweb/commit/a2c8a1a37bfcf8389b280af792262c8263a979a3), [`22bc4c3`](https://github.com/rrweb-io/rrweb/commit/22bc4c334e88f0b8ee5488d9e1e95cd8093a15c8), [`3d1877c`](https://github.com/rrweb-io/rrweb/commit/3d1877cff83d9a018630674fb6e730050ceef812), [`af0962c`](https://github.com/rrweb-io/rrweb/commit/af0962cc6c80b693bbc622520032d17342685cf6), [`57a940a`](https://github.com/rrweb-io/rrweb/commit/57a940afac0bdd14cd82937915d53110b5311673), [`e65465e`](https://github.com/rrweb-io/rrweb/commit/e65465e808178a80a4ba84970f02162ba812955e), [`d872d28`](https://github.com/rrweb-io/rrweb/commit/d872d2809e3ec8d6ff5d3d5f43bc81aff70e7548), [`36da39d`](https://github.com/rrweb-io/rrweb/commit/36da39db366a9f80c28549771ed331090a1c6647), [`b5e30cf`](https://github.com/rrweb-io/rrweb/commit/b5e30cf6cc7f5335d674ef1917a92bdf2895fe9e), [`db20184`](https://github.com/rrweb-io/rrweb/commit/db201841accd2b5df3cd7c88779aa62ab158501c), [`40bbc25`](https://github.com/rrweb-io/rrweb/commit/40bbc25fc287badc317a53f2d3f21b1c9f2b211b), [`22bc4c3`](https://github.com/rrweb-io/rrweb/commit/22bc4c334e88f0b8ee5488d9e1e95cd8093a15c8), [`11f6567`](https://github.com/rrweb-io/rrweb/commit/11f6567fd81ef9ed0f954a7b6d5e39653f56004f), [`490b3e2`](https://github.com/rrweb-io/rrweb/commit/490b3e2b62b62d61e6f6f5391d5b879194c9a221), [`dc20cd4`](https://github.com/rrweb-io/rrweb/commit/dc20cd45cc63058325784444af6bd32ed2cace48), [`3e9e42f`](https://github.com/rrweb-io/rrweb/commit/3e9e42fdfd6349087d7a0345af1b39dd56528502), [`f27e545`](https://github.com/rrweb-io/rrweb/commit/f27e545e1871ed2c1753d37543f556e8ddc406b4), [`7261c43`](https://github.com/rrweb-io/rrweb/commit/7261c43f60973e88325edf832e4d0e057fbff0ae), [`03b5216`](https://github.com/rrweb-io/rrweb/commit/03b5216a9403f1509b4f69d1d71ef9874277fe91), [`ae6908d`](https://github.com/rrweb-io/rrweb/commit/ae6908dcdcd7c732c1ce79eea19de5240bec1151), [`46f1b25`](https://github.com/rrweb-io/rrweb/commit/46f1b252a5919c68c68e825bd6089cc2e7d34e7c), [`e0f862b`](https://github.com/rrweb-io/rrweb/commit/e0f862bac7dbaa9cfd778f5ef0f5f3fd8cbe6def), [`cbbd1e5`](https://github.com/rrweb-io/rrweb/commit/cbbd1e55f1f7fa2eed9fa11e4152b509bdfd88f7), [`a6893f7`](https://github.com/rrweb-io/rrweb/commit/a6893f73abe217a95d28996e01b7ec8261e42de3), [`8aea5b0`](https://github.com/rrweb-io/rrweb/commit/8aea5b00a4dfe5a6f59bd2ae72bb624f45e51e81), [`267e990`](https://github.com/rrweb-io/rrweb/commit/267e990dc0e45a5acaaa3ee89db7ae9171520d54), [`68076b7`](https://github.com/rrweb-io/rrweb/commit/68076b724ff19d198d4f351a05063b85e1705a8c), [`9c6edfe`](https://github.com/rrweb-io/rrweb/commit/9c6edfe2261680b4e92284be69f9d183b1eca8f4), [`a1ec9a2`](https://github.com/rrweb-io/rrweb/commit/a1ec9a273e6634eec67098fdd880ee681648fbbd), [`8059d96`](https://github.com/rrweb-io/rrweb/commit/8059d9695146626b102b2059a3a9b932d5f598f6), [`3b8daa6`](https://github.com/rrweb-io/rrweb/commit/3b8daa6034414dcb74877fb42cea720949e89549), [`bfe14c5`](https://github.com/rrweb-io/rrweb/commit/bfe14c532a3149a38a8fab0a54672405279d636f), [`4014305`](https://github.com/rrweb-io/rrweb/commit/40143059446cee5c042c007b1c2e976f36e172f5), [`efdc167`](https://github.com/rrweb-io/rrweb/commit/efdc167ca6c039d04af83612e3d92498bb9b41a7), [`88ea2d0`](https://github.com/rrweb-io/rrweb/commit/88ea2d05c1869026111c91f7aa14ea7a7193fcd8), [`609b7fa`](https://github.com/rrweb-io/rrweb/commit/609b7fac79a552f746dc880a28927dee382cd082), [`f6f07e9`](https://github.com/rrweb-io/rrweb/commit/f6f07e953376634a4caf28ff8cbfed5a017c4347), [`1e0b273`](https://github.com/rrweb-io/rrweb/commit/1e0b27382210db0168d2a79d82c13698082b0983), [`1fe39ab`](https://github.com/rrweb-io/rrweb/commit/1fe39ab0db7f5d2b04f4a4f39fb5c0cfee33a1f8), [`490b3e2`](https://github.com/rrweb-io/rrweb/commit/490b3e2b62b62d61e6f6f5391d5b879194c9a221), [`979d2b1`](https://github.com/rrweb-io/rrweb/commit/979d2b1847a3d05e2731722952e4d6bd8be54f40), [`1385f7a`](https://github.com/rrweb-io/rrweb/commit/1385f7acc0052f83be1458a7b00e18c026ee393f), [`d7c72bf`](https://github.com/rrweb-io/rrweb/commit/d7c72bff0724b46a6fa94af455220626a27104fe), [`ebcbe8b`](https://github.com/rrweb-io/rrweb/commit/ebcbe8b0d746a0a4c07d3530387f920900f35215), [`123a81e`](https://github.com/rrweb-io/rrweb/commit/123a81e12d072cd95d701231176d7eb2d03b3961), [`05478c3`](https://github.com/rrweb-io/rrweb/commit/05478c36dde03a118099783d908bb3e465e9859c), [`bd9eb70`](https://github.com/rrweb-io/rrweb/commit/bd9eb70629aeb5970f6188025f184ff4b0d5dcd4), [`fc390a9`](https://github.com/rrweb-io/rrweb/commit/fc390a954c4fc17fe2ee0e2b6edba634611349e0), [`bbbfa22`](https://github.com/rrweb-io/rrweb/commit/bbbfa226fc5882a01ecc1607b713f0caf797775e), [`e96f668`](https://github.com/rrweb-io/rrweb/commit/e96f668c86bd0ab5dc190bb2957a170271bb2ebc), [`58c9104`](https://github.com/rrweb-io/rrweb/commit/58c9104eddc8b7994a067a97daae5684e42f892f), [`227d43a`](https://github.com/rrweb-io/rrweb/commit/227d43abb93d57cadc70c760b28c46911bf7d8ff), [`bc84246`](https://github.com/rrweb-io/rrweb/commit/bc84246f78849a80dbb8fe9b4e76117afcc5c3f7), [`d2582e9`](https://github.com/rrweb-io/rrweb/commit/d2582e9a81197130cd93bc1dd778e16fddfb0be3), [`aa79db7`](https://github.com/rrweb-io/rrweb/commit/aa79db7568578ea3a413292450cd64f07481e5dd), [`82f6fec`](https://github.com/rrweb-io/rrweb/commit/82f6fecf36413ecbc994a510144487f1de20d1d5), [`2606a2a`](https://github.com/rrweb-io/rrweb/commit/2606a2a28f2a6d897b8ae4ea3ec40ef0eeacbfaf), [`980a38c`](https://github.com/rrweb-io/rrweb/commit/980a38c816d763833fc3491f56d03c959a41122d), [`2606a2a`](https://github.com/rrweb-io/rrweb/commit/2606a2a28f2a6d897b8ae4ea3ec40ef0eeacbfaf), [`a225d8e`](https://github.com/rrweb-io/rrweb/commit/a225d8e1412a69a761c22eb45565fff0b0ce5c11), [`a82a3b4`](https://github.com/rrweb-io/rrweb/commit/a82a3b42b125aaaea607410b49f012933466c523), [`5c27b76`](https://github.com/rrweb-io/rrweb/commit/5c27b763192bda9dd91806f95df7c1cd0ab083a6), [`b149cf3`](https://github.com/rrweb-io/rrweb/commit/b149cf31ed28cac7b6627972b423d29723524d87), [`a2be77b`](https://github.com/rrweb-io/rrweb/commit/a2be77b82826c4be0e7f3c7c9f7ee50476d5f6f8), [`227d43a`](https://github.com/rrweb-io/rrweb/commit/227d43abb93d57cadc70c760b28c46911bf7d8ff), [`527d9d3`](https://github.com/rrweb-io/rrweb/commit/527d9d3913bae7f0f7741517f4b09f7a99aae57a), [`79837ac`](https://github.com/rrweb-io/rrweb/commit/79837ac8f2f459935f6737210890b5c12033a53b), [`a7c33f2`](https://github.com/rrweb-io/rrweb/commit/a7c33f2093c4d92faf7ae25e8bb0e088d122c13b), [`43e4f5b`](https://github.com/rrweb-io/rrweb/commit/43e4f5b4ad4bb0525a874a545d69443bc58bc47e), [`3cc4323`](https://github.com/rrweb-io/rrweb/commit/3cc4323094065a12f8b65afecd45061d604e245f), [`d38893f`](https://github.com/rrweb-io/rrweb/commit/d38893f6338facf331fd1f6e63c121120b81177d), [`6f4e691`](https://github.com/rrweb-io/rrweb/commit/6f4e691f39cc59b655d1be4f951128beecb88acb), [`d7cf8dd`](https://github.com/rrweb-io/rrweb/commit/d7cf8dd07547f6fb22ef82e341a88357c4053bd3), [`335639a`](https://github.com/rrweb-io/rrweb/commit/335639af9b0ce7f70eb0f38ce113d877c7325158), [`123a81e`](https://github.com/rrweb-io/rrweb/commit/123a81e12d072cd95d701231176d7eb2d03b3961), [`04ee6ed`](https://github.com/rrweb-io/rrweb/commit/04ee6eda57157f0e04f18f907d8f3e59ababc753), [`5fbb904`](https://github.com/rrweb-io/rrweb/commit/5fbb904edb653f3da17e6775ee438d81ef0bba83), [`1e6f71b`](https://github.com/rrweb-io/rrweb/commit/1e6f71b3cddcfafe78b9e40edfbd75e485702e4e), [`d08624c`](https://github.com/rrweb-io/rrweb/commit/d08624cb28add386c3618a0e6607424c3f1884d8), [`2606a2a`](https://github.com/rrweb-io/rrweb/commit/2606a2a28f2a6d897b8ae4ea3ec40ef0eeacbfaf), [`123a81e`](https://github.com/rrweb-io/rrweb/commit/123a81e12d072cd95d701231176d7eb2d03b3961), [`314a8dd`](https://github.com/rrweb-io/rrweb/commit/314a8dde5a13095873b89d07bac7c949918bf817), [`5a78938`](https://github.com/rrweb-io/rrweb/commit/5a789385a341311ba327a768fe0e2f0f2f5002ee), [`3416c3a`](https://github.com/rrweb-io/rrweb/commit/3416c3a769e2bd2ddfbb88f5c4ff139871c567be), [`7c0dc9d`](https://github.com/rrweb-io/rrweb/commit/7c0dc9dfe1564c9d6624557c5b394e7844955882), [`8e47ca1`](https://github.com/rrweb-io/rrweb/commit/8e47ca1021ebb4fc036b37623ef10abf7976d6dd), [`53b83bb`](https://github.com/rrweb-io/rrweb/commit/53b83bb037f9cb30c93179548f436ed776f143ab), [`9cd28b7`](https://github.com/rrweb-io/rrweb/commit/9cd28b703ec08a77dc6b790dbffb20dfb8e9a513), [`07ac5c9`](https://github.com/rrweb-io/rrweb/commit/07ac5c9e1371824ec3ffb705f9250bbe10f4b73e), [`33e01f5`](https://github.com/rrweb-io/rrweb/commit/33e01f5f005580cbab23d2d4c60dd25c0245d8f0), [`02f50d2`](https://github.com/rrweb-io/rrweb/commit/02f50d260cfe72209c94de1679336737f238e216), [`502d15d`](https://github.com/rrweb-io/rrweb/commit/502d15df9f7f43b3408ccfbb3f14c4bb007883c4), [`d0fbe23`](https://github.com/rrweb-io/rrweb/commit/d0fbe23c632021410a6dd45f9028a9a012467261), [`a3de582`](https://github.com/rrweb-io/rrweb/commit/a3de582e9c32be9e0ccd84bb7df756af6b0594f7), [`e08706a`](https://github.com/rrweb-io/rrweb/commit/e08706ae60268b6eb05c6292ef948c71bd423ce3), [`8d209a6`](https://github.com/rrweb-io/rrweb/commit/8d209a62f31c4c80e3e5bc36e47d7282ee854ac7), [`be6bf52`](https://github.com/rrweb-io/rrweb/commit/be6bf52c248c35de1b3491e3a3440ff61f876414), [`aaabdbd`](https://github.com/rrweb-io/rrweb/commit/aaabdbdff5df2abd1a294c40ed89e74bf8b2ec7c), [`1e6f71b`](https://github.com/rrweb-io/rrweb/commit/1e6f71b3cddcfafe78b9e40edfbd75e485702e4e), [`6388fb5`](https://github.com/rrweb-io/rrweb/commit/6388fb5a468e1a860ab8bb5c6826c811dcc3100c), [`c278d06`](https://github.com/rrweb-io/rrweb/commit/c278d068a0e2f1175cce7cc63920ac1fbf4783cf), [`4cb4d0e`](https://github.com/rrweb-io/rrweb/commit/4cb4d0e95a540a366bdec157fe78d9f099514818), [`5e6c132`](https://github.com/rrweb-io/rrweb/commit/5e6c132a4d0e5f5524b2201d6a73dae62b4a0877)]:
  - @rrweb/utils@2.0.0
  - @rrweb/types@2.0.0
  - rrweb@2.0.0
  - @rrweb/record@2.0.0
