// W25Q128 (16 MB) append-only flight log.
//
// * Records are 64 bytes (see lib/RocketCore/src/logrec.h), 4 per page.
// * The log only ever grows until erased. On boot the end is found with a
//   binary search for the first erased (0xFF) record, so no index/FAT is
//   needed and a power cut can never corrupt earlier data.
// * Writes are queued in RAM and programmed one page at a time from poll(),
//   never blocking the flight loop.
// * Erase runs block-by-block from the END backwards, so an interrupted
//   erase still leaves a valid contiguous log.
#pragma once
#include <Arduino.h>

namespace flashlog {

bool begin();
void poll();                                // call every loop
bool append(const uint8_t rec[64]);         // queue one record
void flush();                               // write partial page ASAP

bool ok();
bool full();
bool erasing();
uint32_t capacityRecords();
uint32_t usedRecords();                     // written + queued
uint8_t usedPercent();
uint32_t jedecId();
uint32_t droppedRecords();
uint32_t queued();

void startErase();                          // async
bool readRecord(uint32_t index, uint8_t out[64]);   // blocking (console)
void waitIdle(uint32_t timeoutMs);          // drain queue (console)

}  // namespace flashlog
