cmake_minimum_required(VERSION 3.22)
project(Hit VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(APPLE AND NOT CMAKE_OSX_ARCHITECTURES)
  # Live 12 runs native on Apple Silicon and only lists plugins with a matching slice.
  set(CMAKE_OSX_ARCHITECTURES arm64 CACHE STRING "" FORCE)
endif()
if(APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
  set(CMAKE_OSX_DEPLOYMENT_TARGET 12.0 CACHE STRING "" FORCE)
endif()

option(HIT_BUILD_TESTS "Build the Catch2 unit tests" ON)
option(HIT_DEV_SERVER "Debug only: load the editor page from the Vite dev server instead of the embedded bundle" OFF)

include(FetchContent)
set(FETCHCONTENT_QUIET OFF)

FetchContent_Declare(JUCE
  GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
  GIT_TAG        9.0.2
  GIT_SHALLOW    TRUE
  GIT_PROGRESS   TRUE)
FetchContent_MakeAvailable(JUCE)

# hit_core: everything that decides whether and when a hit happened, and what
# note answers it. Header-only and JUCE-free so the tests compile in seconds.
add_library(hit_core INTERFACE)
target_include_directories(hit_core INTERFACE ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_compile_features(hit_core INTERFACE cxx_std_17)

# Factory presets, embedded. NAMESPACE keeps them apart from the UI bundle's BinaryData.
file(GLOB HIT_FACTORY_PRESETS CONFIGURE_DEPENDS presets/factory/*.json)
juce_add_binary_data(HitPresets NAMESPACE HitPresetsData HEADER_NAME HitPresetsData.h SOURCES ${HIT_FACTORY_PRESETS})
set_target_properties(HitPresets PROPERTIES POSITION_INDEPENDENT_CODE TRUE)

# The editor page: built by Vite from plugins/hit/ui, embedded as HitUiData. Fixed
# output names (vite.config.ts) let CMake know the files at configure time.
set(HIT_UI_DIR ${CMAKE_CURRENT_SOURCE_DIR}/ui)
set(HIT_UI_FILES ${HIT_UI_DIR}/dist/index.html ${HIT_UI_DIR}/dist/assets/index.js ${HIT_UI_DIR}/dist/assets/index.css)
file(GLOB_RECURSE HIT_UI_SOURCES CONFIGURE_DEPENDS ${HIT_UI_DIR}/src/*)
list(APPEND HIT_UI_SOURCES ${HIT_UI_DIR}/index.html ${HIT_UI_DIR}/vite.config.ts ${HIT_UI_DIR}/package.json)
find_program(BUN_EXECUTABLE bun REQUIRED)
add_custom_command(OUTPUT ${HIT_UI_FILES}
  COMMAND ${BUN_EXECUTABLE} run --cwd ${HIT_UI_DIR} build
  DEPENDS ${HIT_UI_SOURCES}
  COMMENT "Building the Hit editor page (vite)"
  VERBATIM)
add_custom_target(HitUiBuild DEPENDS ${HIT_UI_FILES})
juce_add_binary_data(HitUi NAMESPACE HitUiData HEADER_NAME HitUiData.h SOURCES ${HIT_UI_FILES})
add_dependencies(HitUi HitUiBuild)
set_target_properties(HitUi PROPERTIES POSITION_INDEPENDENT_CODE TRUE)

juce_add_plugin(Hit
  COMPANY_NAME "Golden Mule"
  PLUGIN_MANUFACTURER_CODE GldM
  PLUGIN_CODE "Hit!"                      # exactly one upper-case; fixed so hosts keep recognising it
  FORMATS VST3 AU Standalone
  PRODUCT_NAME "Hit"
  BUNDLE_ID com.goldenmule.hit
  IS_SYNTH FALSE                          # an effect on the drum track
  NEEDS_MIDI_INPUT FALSE
  NEEDS_MIDI_OUTPUT TRUE                  # Live: notes only, VST3 only
  IS_MIDI_EFFECT FALSE                    # must stay FALSE or Live refuses the VST3
  AU_MAIN_TYPE kAudioUnitType_Effect      # pin aufx regardless of the MIDI flags
  VST3_CATEGORIES Fx Generator Stereo
  NEEDS_WEB_BROWSER TRUE
  NEEDS_CURL FALSE
  COPY_PLUGIN_AFTER_BUILD TRUE)           # -> ~/Library/Audio/Plug-Ins/{VST3,Components}

target_sources(Hit PRIVATE
  src/PluginProcessor.cpp
  src/PluginEditor.cpp
  src/WebBridge.cpp
  src/state/Presets.cpp)

target_compile_definitions(Hit PUBLIC
  JUCE_WEB_BROWSER=1
  JUCE_USE_CURL=0
  JUCE_VST3_CAN_REPLACE_VST2=0
  JUCE_DISPLAY_SPLASH_SCREEN=0
  HIT_DEV_SERVER=$<BOOL:${HIT_DEV_SERVER}>)

target_link_libraries(Hit
  PRIVATE
    hit_core
    HitPresets
    HitUi
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
  PUBLIC
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags
    juce::juce_recommended_warning_flags)

if(HIT_BUILD_TESTS)
  FetchContent_Declare(Catch2
    GIT_REPOSITORY https://github.com/catchorg/Catch2.git
    GIT_TAG        v3.9.1
    GIT_SHALLOW    TRUE)
  FetchContent_MakeAvailable(Catch2)

  list(APPEND CMAKE_MODULE_PATH ${catch2_SOURCE_DIR}/extras)
  include(CTest)
  include(Catch)

  # hit_tests: the JUCE-free core (dsp/, midi/), seconds to build.
  file(GLOB HIT_TEST_SOURCES CONFIGURE_DEPENDS tests/*.test.cpp)
  list(FILTER HIT_TEST_SOURCES EXCLUDE REGEX "tests/juce_.*")
  add_executable(hit_tests ${HIT_TEST_SOURCES})
  target_include_directories(hit_tests PRIVATE tests)
  target_link_libraries(hit_tests PRIVATE hit_core Catch2::Catch2WithMain)
  target_compile_options(hit_tests PRIVATE -Wall -Wextra -Wpedantic)
  catch_discover_tests(hit_tests)

  # hit_juce_tests: the processor, state and engine, against real JUCE modules.
  file(GLOB HIT_JUCE_TEST_SOURCES CONFIGURE_DEPENDS tests/juce_*.test.cpp)
  juce_add_console_app(hit_juce_tests PRODUCT_NAME "hit_juce_tests")
  target_sources(hit_juce_tests PRIVATE ${HIT_JUCE_TEST_SOURCES} tests/juce_main.cpp src/PluginProcessor.cpp src/state/Presets.cpp)
  target_include_directories(hit_juce_tests PRIVATE src tests)
  target_compile_definitions(hit_juce_tests PRIVATE
    HIT_NO_PLUGIN_ENTRY=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_MODAL_LOOPS_PERMITTED=0
    HIT_UI_IDS_PATH="${CMAKE_CURRENT_SOURCE_DIR}/ui/src/bridge/ids.ts")
  target_link_libraries(hit_juce_tests PRIVATE
    hit_core HitPresets Catch2::Catch2
    juce::juce_audio_processors juce::juce_audio_formats juce::juce_audio_utils juce::juce_dsp
    juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
  catch_discover_tests(hit_juce_tests)
endif()
