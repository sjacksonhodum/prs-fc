# Host (PC) build of the portable flight core + tests.
SRC_DIR := ../../lib/RocketCore/src
SRCS := test_core.cpp $(wildcard $(SRC_DIR)/*.cpp)
CXXFLAGS := -std=c++17 -O2 -Wall -Wextra -Wno-unused-parameter -I$(SRC_DIR) -fsanitize=address,undefined

all: run msp generic sensors

test_core: $(SRCS) $(wildcard $(SRC_DIR)/*.h)
	$(CXX) $(CXXFLAGS) $(SRCS) -o $@ -lm

run: test_core
	./test_core

# The configurator bridge (src/msp_host.cpp) on the PC, checked with the web
# configurator's own parsers. Needs Node 18+.
MSP_SRCS := msp_host_test.cpp ../../src/msp_host.cpp ../../src/vtx.cpp ../../src/pdb.cpp ../../src/osd_screens.cpp ../../src/settings.cpp ../../src/mav_link.cpp ../../src/logindex.cpp ../../src/boardcfg.cpp $(wildcard $(SRC_DIR)/*.cpp)
msp_host_test: $(MSP_SRCS) ../../src/*.h ../../include/*.h ../../include/boards/*.h stubs/Arduino.h
	$(CXX) -std=gnu++17 -O1 -Wall -Wno-unused-parameter -fsanitize=address,undefined -DBOARD_FOXEER_H743 -Istubs -I../../include -I../../src -I$(SRC_DIR) $(MSP_SRCS) -o $@ -lm

msp: msp_host_test
	node check_msp.mjs

clean:
	rm -f test_core proto_tool msp_host_test

proto_tool: proto_tool.cpp $(wildcard $(SRC_DIR)/*.cpp) $(wildcard $(SRC_DIR)/*.h)
	$(CXX) -std=c++17 -O1 -I$(SRC_DIR) proto_tool.cpp $(SRC_DIR)/crsf.cpp $(SRC_DIR)/rocket_proto.cpp -o $@

msp_generic_test: $(MSP_SRCS) ../../src/*.h ../../include/*.h ../../include/boards/*.h stubs/Arduino.h
	$(CXX) -std=gnu++17 -O1 -Wall -Wno-unused-parameter -fsanitize=address,undefined -DBOARD_GENERIC -DSTM32F405xx -Istubs -I../../include -I../../src -I$(SRC_DIR) $(MSP_SRCS) -o $@ -lm

generic: msp_generic_test
	node check_generic.mjs

sensors_test: sensors_test.cpp ../../src/baro.cpp ../../src/boardcfg.cpp ../../src/*.h stubs/Arduino.h stubs/Wire.h
	$(CXX) -std=gnu++17 -O1 -Wall -Wno-unused-parameter -fsanitize=address,undefined -DBOARD_FOXEER_H743 -Istubs -I../../include -I../../src sensors_test.cpp ../../src/baro.cpp ../../src/boardcfg.cpp -o $@ -lm

sensors: sensors_test
	./sensors_test
