# Measure integer exponent storage for GE matrix products

## Investigation

GE matrix multiplication remained visible in the Spider-Man 3 combat profile. A scratch prototype stored the left operand's exponents in an integer array. An integer sentinel below the valid exponent sum range replaced negative infinity for zero and NaN operands.

## Verification

Both variants matched the ordered GE dot-product reference on 10,000 mixed matrices, including signed zeros, subnormals, infinities and NaNs. Each timed sample ran 220,000 view-world and projection products and returned the same checksum. Across four alternating Node runs, the current floating-point array measured 79.6–82.6 ms and the integer array measured 81.2–86.2 ms. The prototype was discarded before a browser comparison.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
