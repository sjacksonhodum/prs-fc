// System clock for the generic F4 / F7 builds. The STM32 core's generic
// variants run from the internal oscillator, which isn't accurate enough for
// reliable USB on these chips (they have no USB clock trimming). Flight
// controllers almost all have an 8 MHz crystal (HSE_VALUE in platformio.ini):
// use it, and fall back to the internal oscillator if it doesn't start.
#if defined(STM32F4xx) || defined(STM32F7xx)
#include "stm32_def.h"

static int configure(uint32_t source) {
  RCC_OscInitTypeDef o = {0};
  RCC_ClkInitTypeDef c = {0};
  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);
  if (source == RCC_OSCILLATORTYPE_HSE) {
    o.OscillatorType = RCC_OSCILLATORTYPE_HSE;
    o.HSEState = RCC_HSE_ON;
    o.PLL.PLLSource = RCC_PLLSOURCE_HSE;
    o.PLL.PLLM = HSE_VALUE / 1000000;            // 1 MHz PLL input
  } else {
    o.OscillatorType = RCC_OSCILLATORTYPE_HSI;
    o.HSIState = RCC_HSI_ON;
    o.HSICalibrationValue = RCC_HSICALIBRATION_DEFAULT;
    o.PLL.PLLSource = RCC_PLLSOURCE_HSI;
    o.PLL.PLLM = 16;
  }
  o.PLL.PLLState = RCC_PLL_ON;
  uint32_t latency;
#if defined(STM32F411xE)
  o.PLL.PLLN = 384; o.PLL.PLLP = RCC_PLLP_DIV4; o.PLL.PLLQ = 8;     // 96 MHz, USB 48 MHz
  c.APB1CLKDivider = RCC_HCLK_DIV2; c.APB2CLKDivider = RCC_HCLK_DIV1;
  latency = FLASH_LATENCY_3;
#elif defined(STM32F4xx)
  o.PLL.PLLN = 336; o.PLL.PLLP = RCC_PLLP_DIV2; o.PLL.PLLQ = 7;     // 168 MHz, USB 48 MHz
  c.APB1CLKDivider = RCC_HCLK_DIV4; c.APB2CLKDivider = RCC_HCLK_DIV2;
  latency = FLASH_LATENCY_5;
#else
  o.PLL.PLLN = 432; o.PLL.PLLP = RCC_PLLP_DIV2; o.PLL.PLLQ = 9;     // 216 MHz, USB 48 MHz
  c.APB1CLKDivider = RCC_HCLK_DIV4; c.APB2CLKDivider = RCC_HCLK_DIV2;
  latency = FLASH_LATENCY_7;
#endif
  if (HAL_RCC_OscConfig(&o) != HAL_OK) return 0;
#if defined(STM32F7xx)
  if (HAL_PWREx_EnableOverDrive() != HAL_OK) return 0;
#endif
  c.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
  c.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  c.AHBCLKDivider = RCC_SYSCLK_DIV1;
  if (HAL_RCC_ClockConfig(&c, latency) != HAL_OK) return 0;
#if defined(STM32F7xx)
  RCC_PeriphCLKInitTypeDef p = {0};
  p.PeriphClockSelection = RCC_PERIPHCLK_CLK48;
  p.Clk48ClockSelection = RCC_CLK48SOURCE_PLL;
  if (HAL_RCCEx_PeriphCLKConfig(&p) != HAL_OK) return 0;
#endif
  return 1;
}

void SystemClock_Config(void) {
  if (configure(RCC_OSCILLATORTYPE_HSE)) return;
  HAL_RCC_DeInit();
  configure(RCC_OSCILLATORTYPE_HSI);
}
#endif
