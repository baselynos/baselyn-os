// Every function the engine knows, as Excel's syntax line writes it: its arguments (which are optional, which
// repeat) and what it gives, in a few words. What it's for: how many values a function takes between its brackets
// (Excel refuses a formula with fewer or more, and treats a file holding one as damaged: formula.ts formulaProblem,
// check.ts), and the help shown while a formula is typed. No DOM, no imports.
// Built from Microsoft's help article on each function (its syntax line); the descriptions are this file's own words.

// One line a function: NAME|its arguments as Excel's syntax line writes them|what it gives.
const TABLE = `ABS|number|The absolute value of a number
ACCRINT|issue, first_interest, settlement, rate, par, frequency, [basis], [calc_method]|Interest a security that pays periodically has built up
ACCRINTM|issue, settlement, rate, par, [basis]|Interest a security that pays at maturity has built up
ACOS|number|The arccosine of a number, in radians
ACOSH|number|The inverse hyperbolic cosine
ACOT|number|The arccotangent of a number
ACOTH|number|The inverse hyperbolic cotangent
AGGREGATE|function_num, options, ref1, [ref2], …|A total (sum, average, count…) that can leave out hidden rows and errors
AMORDEGRC|cost, date_purchased, first_period, salvage, period, rate, [basis]|Depreciation for a period, French system with a coefficient
AMORLINC|cost, date_purchased, first_period, salvage, period, rate, [basis]|Depreciation for a period, French system
AND|logical1, [logical2], …|TRUE when every argument is TRUE
ARABIC|text|A Roman numeral as a number
ASIN|number|The arcsine of a number
ASINH|number|The inverse hyperbolic sine
ATAN|number|The arctangent of a number
ATAN2|x_num, y_num|The arctangent of x and y coordinates
ATANH|number|The inverse hyperbolic tangent
AVEDEV|number1, [number2], …|How far numbers lie from their mean, on average
AVERAGE|number1, [number2], …|The average of the numbers
AVERAGEA|value1, [value2], …|The average, text counting as 0 and TRUE as 1
AVERAGEIF|range, criteria, [average_range]|The average of the cells that meet a condition
AVERAGEIFS|average_range, criteria_range1, criteria1, [criteria_range2, criteria2], …|The average of the cells that meet every condition
BASE|number, radix, [min_length]|A number written in another base
BESSELI|x, n|The modified Bessel function In(x)
BESSELJ|x, n|The Bessel function Jn(x)
BESSELK|x, n|The modified Bessel function Kn(x)
BESSELY|x, n|The Bessel function Yn(x)
BETA.DIST|x, alpha, beta, cumulative, [A], [B]|The beta distribution
BETA.INV|probability, alpha, beta, [A], [B]|The inverse of the cumulative beta distribution
BETADIST|x, alpha, beta, [A], [B]|The cumulative beta distribution (the older name)
BETAINV|probability, alpha, beta, [A], [B]|The inverse of the cumulative beta distribution (the older name)
BIN2DEC|number|A binary number as decimal
BIN2HEX|number, [places]|A binary number as hexadecimal
BIN2OCT|number, [places]|A binary number as octal
BINOM.DIST|number_s, trials, probability_s, cumulative|The binomial distribution
BINOM.DIST.RANGE|trials, probability_s, number_s, [number_s2]|The chance of a number of successes, or of a range of them
BINOM.INV|trials, probability_s, alpha|The fewest successes whose cumulative chance reaches alpha
BINOMDIST|number_s, trials, probability_s, cumulative|The binomial distribution (the older name)
BITAND|number1, number2|Bitwise AND of two numbers
BITLSHIFT|number, shift_amount|A number shifted left by some bits
BITOR|number1, number2|Bitwise OR of two numbers
BITRSHIFT|number, shift_amount|A number shifted right by some bits
BITXOR|number1, number2|Bitwise exclusive OR of two numbers
BYCOL|array, lambda|A LAMBDA run on each column, one answer a column
BYROW|array, lambda|A LAMBDA run on each row, one answer a row
CEILING|number, significance|A number rounded up to a multiple
CEILING.MATH|number, [significance], [mode]|A number rounded up to a whole number or a multiple
CEILING.PRECISE|number, [significance]|A number rounded up to a multiple, whatever its sign
CHAR|number|The character with this code
CHIDIST|x, deg_freedom|The right-tailed chi-squared distribution (the older name)
CHIDISTRT|x, deg_freedom|The right-tailed chi-squared distribution
CHIINV|probability, deg_freedom|The inverse of the right-tailed chi-squared distribution (the older name)
CHIINVRT|probability, deg_freedom|The inverse of the right-tailed chi-squared distribution
CHISQ.DIST|x, deg_freedom, cumulative|The chi-squared distribution
CHISQ.DIST.RT|x, deg_freedom|The right-tailed chi-squared distribution
CHISQ.INV|probability, deg_freedom|The inverse of the left-tailed chi-squared distribution
CHISQ.INV.RT|probability, deg_freedom|The inverse of the right-tailed chi-squared distribution
CHISQ.TEST|actual_range, expected_range|The chi-squared test of independence
CHITEST|actual_range, expected_range|The chi-squared test (the older name)
CHOOSE|index_num, value1, [value2], …|The value at a place in a list
CHOOSECOLS|array, col_num1, [col_num2], …|The columns asked for, out of an array
CHOOSEROWS|array, row_num1, [row_num2], …|The rows asked for, out of an array
CLEAN|text|Text without the characters that don't print
CODE|text|The code of a text's first character
COLUMN|[reference]|The column number of a reference
COLUMNS|array|How many columns an array has
COMBIN|number, number_chosen|The number of combinations
COMBINA|number, number_chosen|The number of combinations, repeats allowed
COMPLEX|real_num, i_num, [suffix]|A complex number from its two parts
CONCAT|text1, [text2], …|Texts joined together
CONCATENATE|text1, [text2], …|Texts joined together (the older name)
CONFIDENCE|alpha, standard_dev, size|A confidence interval for a mean (the older name)
CONFIDENCE.NORM|alpha, standard_dev, size|A confidence interval for a mean, normal distribution
CONFIDENCE.T|alpha, standard_dev, size|A confidence interval for a mean, Student's t
CONVERT|number, from_unit, to_unit|A measurement in another unit
CORREL|array1, array2|How closely two sets of numbers move together
COS|number|The cosine of an angle
COSH|number|The hyperbolic cosine
COT|number|The cotangent of an angle
COTH|number|The hyperbolic cotangent
COUNT|value1, [value2], …|How many numbers there are
COUNTA|value1, [value2], …|How many cells aren't empty
COUNTBLANK|range|How many cells are empty
COUNTIF|range, criteria|How many cells meet a condition
COUNTIFS|criteria_range1, criteria1, [criteria_range2, criteria2], …|How many cells meet every condition
COUPDAYBS|settlement, maturity, frequency, [basis]|Days from the start of the coupon period to settlement
COUPDAYS|settlement, maturity, frequency, [basis]|Days in the coupon period settlement falls in
COUPDAYSNC|settlement, maturity, frequency, [basis]|Days from settlement to the next coupon date
COUPNCD|settlement, maturity, frequency, [basis]|The next coupon date after settlement
COUPNUM|settlement, maturity, frequency, [basis]|How many coupons are paid from settlement to maturity
COUPPCD|settlement, maturity, frequency, [basis]|The coupon date before settlement
COVAR|array1, array2|The covariance (the older name)
COVARIANCE.P|array1, array2|The covariance of a population
COVARIANCE.S|array1, array2|The covariance of a sample
CRITBINOM|trials, probability_s, alpha|The fewest successes whose cumulative chance reaches alpha (the older name)
CSC|number|The cosecant of an angle
CSCH|number|The hyperbolic cosecant
CUMIPMT|rate, nper, pv, start_period, end_period, type|The interest paid on a loan between two periods
CUMPRINC|rate, nper, pv, start_period, end_period, type|The principal paid on a loan between two periods
DATE|year, month, day|A date from its year, month and day
DATEDIF|start_date, end_date, unit|The days, months or years between two dates
DATEVALUE|date_text|A date written as text, as a date
DAVERAGE|database, field, criteria|The average of a field over the records that match
DAY|serial_number|The day of the month
DAYS|end_date, start_date|The days between two dates
DAYS360|start_date, end_date, [method]|The days between two dates on a 360-day year
DB|cost, salvage, life, period, [month]|Depreciation by the fixed-declining balance method
DCOUNT|database, field, criteria|How many numbers a field holds over the records that match
DCOUNTA|database, field, criteria|How many of the matching records' fields aren't empty
DDB|cost, salvage, life, period, [factor]|Depreciation by the double-declining balance method
DEC2BIN|number, [places]|A decimal number as binary
DEC2HEX|number, [places]|A decimal number as hexadecimal
DEC2OCT|number, [places]|A decimal number as octal
DECIMAL|text, radix|A number written in another base, as decimal
DEGREES|angle|Radians as degrees
DELTA|number1, [number2]|1 when two numbers are equal, else 0
DEVSQ|number1, [number2], …|The sum of the squared distances from the mean
DGET|database, field, criteria|The one value of a field in the record that matches
DISC|settlement, maturity, pr, redemption, [basis]|The discount rate of a security
DMAX|database, field, criteria|The largest value of a field over the records that match
DMIN|database, field, criteria|The smallest value of a field over the records that match
DOLLAR|number, [decimals]|A number as currency text
DOLLARDE|fractional_dollar, fraction|A price written as a fraction, as a decimal
DOLLARFR|decimal_dollar, fraction|A decimal price written as a fraction
DPRODUCT|database, field, criteria|The product of a field over the records that match
DROP|array, rows, [columns]|An array without some rows or columns at its start or end
DSTDEV|database, field, criteria|The sample standard deviation over the records that match
DSTDEVP|database, field, criteria|The population standard deviation over the records that match
DSUM|database, field, criteria|The sum of a field over the records that match
DURATION|settlement, maturity, coupon, yld, frequency, [basis]|The Macaulay duration of a security
DVAR|database, field, criteria|The sample variance over the records that match
DVARP|database, field, criteria|The population variance over the records that match
EDATE|start_date, months|The date so many months before or after
EFFECT|nominal_rate, npery|The effective yearly interest rate
EOMONTH|start_date, months|The last day of the month so many months away
ERF|lower_limit, [upper_limit]|The error function
ERFC|x|The complementary error function
ERROR.TYPE|error_val|The number of an error value
EVEN|number|A number rounded up to an even whole number
EXACT|text1, text2|TRUE when two texts are exactly the same
EXP|number|e raised to a power
EXPAND|array, rows, [columns], [pad_with]|An array grown to a size
EXPON.DIST|x, lambda, cumulative|The exponential distribution
EXPONDIST|x, lambda, cumulative|The exponential distribution (the older name)
F.DIST|x, deg_freedom1, deg_freedom2, cumulative|The F distribution
F.DIST.RT|x, deg_freedom1, deg_freedom2|The right-tailed F distribution
F.INV|probability, deg_freedom1, deg_freedom2|The inverse of the F distribution
F.INV.RT|probability, deg_freedom1, deg_freedom2|The inverse of the right-tailed F distribution
F.TEST|array1, array2|The F-test of two sets' variances
FACT|number|The factorial of a number
FACTDOUBLE|number|The double factorial of a number
FALSE||The logical value FALSE
FDIST|x, deg_freedom1, deg_freedom2|The right-tailed F distribution (the older name)
FILTER|array, include, [if_empty]|The rows or columns of an array that pass a test
FIND|find_text, within_text, [start_num]|Where one text starts in another (capitals count)
FINV|probability, deg_freedom1, deg_freedom2|The inverse of the right-tailed F distribution (the older name)
FISHER|x|The Fisher transformation
FISHERINV|y|The inverse of the Fisher transformation
FIXED|number, [decimals], [no_commas]|A number as text with so many decimals
FLOOR|number, significance|A number rounded down to a multiple
FLOOR.MATH|number, [significance], [mode]|A number rounded down to a whole number or a multiple
FLOOR.PRECISE|number, [significance]|A number rounded down to a multiple, whatever its sign
FORECAST|x, known_y's, known_x's|A value on the straight-line trend (the older name)
FORECAST.LINEAR|x, known_y's, known_x's|A value on the straight-line trend
FORMULATEXT|reference|A cell's formula, as text
FREQUENCY|data_array, bins_array|How many values fall in each range
FTEST|array1, array2|The F-test (the older name)
FV|rate, nper, pmt, [pv], [type]|What an investment will be worth
FVSCHEDULE|principal, schedule|What an amount grows to under a series of interest rates
GAMMA|number|The gamma function
GAMMA.DIST|x, alpha, beta, cumulative|The gamma distribution
GAMMA.INV|probability, alpha, beta|The inverse of the cumulative gamma distribution
GAMMADIST|x, alpha, beta, cumulative|The gamma distribution (the older name)
GAMMAINV|probability, alpha, beta|The inverse of the gamma distribution (the older name)
GAMMALN|x|The natural logarithm of the gamma function
GAMMALN.PRECISE|x|The natural logarithm of the gamma function
GAUSS|x|The chance a standard normal value lies between the mean and x
GCD|number1, [number2], …|The greatest common divisor
GEOMEAN|number1, [number2], …|The geometric mean
GESTEP|number, [step]|1 when a number is at least step, else 0
GROWTH|known_y's, [known_x's], [new_x's], [const]|Values on an exponential trend
HARMEAN|number1, [number2], …|The harmonic mean
HEX2BIN|number, [places]|A hexadecimal number as binary
HEX2DEC|number|A hexadecimal number as decimal
HEX2OCT|number, [places]|A hexadecimal number as octal
HLOOKUP|lookup_value, table_array, row_index_num, [range_lookup]|Finds a value in a table's top row and gives a value from a row below
HOUR|serial_number|The hour of a time
HSTACK|array1, [array2], …|Arrays side by side, as one
HYPERLINK|link_location, [friendly_name]|A link to a web page, a file or a place
HYPGEOM.DIST|sample_s, number_sample, population_s, number_pop, cumulative|The hypergeometric distribution
HYPGEOMDIST|sample_s, number_sample, population_s, number_pop|The hypergeometric distribution (the older name)
IF|logical_test, value_if_true, [value_if_false]|One value when a test is TRUE, another when it's FALSE
IFERROR|value, value_if_error|A value, or another one when it's an error
IFNA|value, value_if_na|A value, or another one when it's #N/A
IFS|logical_test1, value_if_true1, [logical_test2, value_if_true2], …|The value for the first test that's TRUE
IMABS|inumber|The absolute value of a complex number
IMAGINARY|inumber|The imaginary part of a complex number
IMARGUMENT|inumber|The angle of a complex number
IMCONJUGATE|inumber|The conjugate of a complex number
IMCOS|inumber|The cosine of a complex number
IMCOSH|inumber|The hyperbolic cosine of a complex number
IMCOT|inumber|The cotangent of a complex number
IMCSC|inumber|The cosecant of a complex number
IMCSCH|inumber|The hyperbolic cosecant of a complex number
IMDIV|inumber1, inumber2|One complex number divided by another
IMEXP|inumber|e raised to a complex power
IMLN|inumber|The natural logarithm of a complex number
IMLOG10|inumber|The base-10 logarithm of a complex number
IMLOG2|inumber|The base-2 logarithm of a complex number
IMPOWER|inumber, number|A complex number raised to a power
IMPRODUCT|inumber1, [inumber2], …|Complex numbers multiplied together
IMREAL|inumber|The real part of a complex number
IMSEC|inumber|The secant of a complex number
IMSECH|inumber|The hyperbolic secant of a complex number
IMSIN|inumber|The sine of a complex number
IMSINH|inumber|The hyperbolic sine of a complex number
IMSQRT|inumber|The square root of a complex number
IMSUB|inumber1, inumber2|One complex number less another
IMSUM|inumber1, [inumber2], …|Complex numbers added up
IMTAN|inumber|The tangent of a complex number
INDEX|array, row_num, [column_num], [area_num]|The value at a row and column of a range
INDIRECT|ref_text, [a1]|The reference a text names
INT|number|A number rounded down to a whole number
INTERCEPT|known_y's, known_x's|Where the trend line crosses the y axis
INTRATE|settlement, maturity, investment, redemption, [basis]|The interest rate of a fully invested security
IPMT|rate, per, nper, pv, [fv], [type]|The interest part of one payment
IRR|values, [guess]|The internal rate of return
ISBLANK|value|TRUE when a cell is empty
ISERR|value|TRUE for any error but #N/A
ISERROR|value|TRUE for any error
ISEVEN|number|TRUE when a number is even
ISFORMULA|reference|TRUE when a cell holds a formula
ISLOGICAL|value|TRUE for TRUE or FALSE
ISNA|value|TRUE for #N/A
ISNONTEXT|value|TRUE for anything but text
ISNUMBER|value|TRUE for a number
ISO.CEILING|number, [significance]|A number rounded up to a multiple, whatever its sign
ISODD|number|TRUE when a number is odd
ISOMITTED|argument|TRUE when a LAMBDA's argument was left out
ISOWEEKNUM|date|The ISO week number of a date
ISPMT|rate, per, nper, pv|The interest of one period of a loan paid off evenly
ISTEXT|value|TRUE for text
KURT|number1, [number2], …|The kurtosis of a set of numbers
LAMBDA|[parameter1], …, calculation|A function of your own
LARGE|array, k|The k-th largest value
LCM|number1, [number2], …|The least common multiple
LEFT|text, [num_chars]|The first characters of a text
LEN|text|How many characters a text has
LET|name1, name_value1, [name2, name_value2], …, calculation|Names for values, used in a calculation
LINEST|known_y's, [known_x's], [const], [stats]|The figures of a straight-line fit
LN|number|The natural logarithm
LOG|number, [base]|The logarithm in a base (10 when left out)
LOG10|number|The base-10 logarithm
LOGEST|known_y's, [known_x's], [const], [stats]|The figures of an exponential fit
LOGINV|probability, mean, standard_dev|The inverse of the lognormal distribution (the older name)
LOGNORM.DIST|x, mean, standard_dev, cumulative|The lognormal distribution
LOGNORM.INV|probability, mean, standard_dev|The inverse of the lognormal distribution
LOGNORMDIST|x, mean, standard_dev|The cumulative lognormal distribution (the older name)
LOOKUP|lookup_value, lookup_vector, [result_vector]|Finds a value in a row or column and gives the matching one
LOWER|text|Text in small letters
MAKEARRAY|rows, columns, lambda|An array made by a LAMBDA, place by place
MAP|array1, [array2], …, lambda|Each value passed through a LAMBDA
MATCH|lookup_value, lookup_array, [match_type]|Where a value is in a range
MAX|number1, [number2], …|The largest number
MAXA|value1, [value2], …|The largest value, text counting as 0 and TRUE as 1
MAXIFS|max_range, criteria_range1, criteria1, [criteria_range2, criteria2], …|The largest value of the cells that meet every condition
MDURATION|settlement, maturity, coupon, yld, frequency, [basis]|The modified duration of a security
MEDIAN|number1, [number2], …|The middle number
MID|text, start_num, num_chars|Characters from the middle of a text
MIN|number1, [number2], …|The smallest number
MINA|value1, [value2], …|The smallest value, text counting as 0 and TRUE as 1
MINIFS|min_range, criteria_range1, criteria1, [criteria_range2, criteria2], …|The smallest value of the cells that meet every condition
MINUTE|serial_number|The minute of a time
MIRR|values, finance_rate, reinvest_rate|The modified internal rate of return
MMULT|array1, array2|The matrix product of two arrays
MOD|number, divisor|The remainder after dividing
MODE|number1, [number2], …|The most frequent value (the older name)
MODE.MULT|number1, [number2], …|The most frequent values, as an array
MODE.SNGL|number1, [number2], …|The most frequent value
MONTH|serial_number|The month of a date
MROUND|number, multiple|A number rounded to the nearest multiple
MULTINOMIAL|number1, [number2], …|The multinomial of a set of numbers
MUNIT|dimension|The identity matrix of a size
N|value|A value as a number
NA||The error value #N/A
NEGBINOM.DIST|number_f, number_s, probability_s, cumulative|The negative binomial distribution
NEGBINOMDIST|number_f, number_s, probability_s|The negative binomial distribution (the older name)
NETWORKDAYS|start_date, end_date, [holidays]|The working days between two dates
NETWORKDAYS.INTL|start_date, end_date, [weekend], [holidays]|The working days between two dates, the weekend as chosen
NOMINAL|effect_rate, npery|The nominal yearly interest rate
NORM.DIST|x, mean, standard_dev, cumulative|The normal distribution
NORM.INV|probability, mean, standard_dev|The inverse of the normal distribution
NORM.S.DIST|z, cumulative|The standard normal distribution
NORM.S.INV|probability|The inverse of the standard normal distribution
NORMDIST|x, mean, standard_dev, cumulative|The normal distribution (the older name)
NORMINV|probability, mean, standard_dev|The inverse of the normal distribution (the older name)
NORMSDIST|z|The cumulative standard normal distribution (the older name)
NORMSINV|probability|The inverse of the standard normal distribution (the older name)
NOT|logical|The opposite of a logical value
NOW||The date and time now
NPER|rate, pmt, pv, [fv], [type]|How many periods an investment takes
NPV|rate, value1, [value2], …|The net present value of cash flows
NUMBERVALUE|text, [decimal_separator], [group_separator]|Text as a number, whatever the separators
OCT2BIN|number, [places]|An octal number as binary
OCT2DEC|number|An octal number as decimal
OCT2HEX|number, [places]|An octal number as hexadecimal
ODD|number|A number rounded up to an odd whole number
ODDFPRICE|settlement, maturity, issue, first_coupon, rate, yld, redemption, frequency, [basis]|The price of a security with an odd first period
ODDFYIELD|settlement, maturity, issue, first_coupon, rate, pr, redemption, frequency, [basis]|The yield of a security with an odd first period
ODDLPRICE|settlement, maturity, last_interest, rate, yld, redemption, frequency, [basis]|The price of a security with an odd last period
ODDLYIELD|settlement, maturity, last_interest, rate, pr, redemption, frequency, [basis]|The yield of a security with an odd last period
OFFSET|reference, rows, cols, [height], [width]|A reference moved and sized from another
OR|logical1, [logical2], …|TRUE when any argument is TRUE
PDURATION|rate, pv, fv|How many periods an investment takes to reach a value
PEARSON|array1, array2|The Pearson correlation coefficient
PERCENTILE|array, k|The k-th percentile (the older name)
PERCENTILE.EXC|array, k|The k-th percentile, k between 0 and 1 not counting the ends
PERCENTILE.INC|array, k|The k-th percentile, k from 0 to 1
PERCENTRANK|array, x, [significance]|A value's rank as a percentage (the older name)
PERCENTRANK.EXC|array, x, [significance]|A value's rank as a percentage, not counting the ends
PERCENTRANK.INC|array, x, [significance]|A value's rank as a percentage, from 0 to 1
PERMUT|number, number_chosen|The number of permutations
PERMUTATIONA|number, number_chosen|The number of permutations, repeats allowed
PHI|x|The standard normal density
PI||The number pi
PMT|rate, nper, pv, [fv], [type]|The payment on a loan
POISSON|x, mean, cumulative|The Poisson distribution (the older name)
POISSON.DIST|x, mean, cumulative|The Poisson distribution
POWER|number, power|A number raised to a power
PPMT|rate, per, nper, pv, [fv], [type]|The principal part of one payment
PRICE|settlement, maturity, rate, yld, redemption, frequency, [basis]|The price per 100 of a security that pays periodically
PRICEDISC|settlement, maturity, discount, redemption, [basis]|The price per 100 of a discounted security
PRICEMAT|settlement, maturity, issue, rate, yld, [basis]|The price per 100 of a security that pays at maturity
PROB|x_range, prob_range, [lower_limit], [upper_limit]|The chance values lie between two limits
PRODUCT|number1, [number2], …|The numbers multiplied together
PROPER|text|Text with each word starting in a capital
PV|rate, nper, pmt, [fv], [type]|What an investment is worth now
QUARTILE|array, quart|A quartile (the older name)
QUARTILE.EXC|array, quart|A quartile, not counting the ends
QUARTILE.INC|array, quart|A quartile, from 0 to 4
QUOTIENT|numerator, denominator|The whole-number part of a division
RADIANS|angle|Degrees as radians
RAND||A random number from 0 to 1
RANDARRAY|[rows], [columns], [min], [max], [whole_number]|An array of random numbers
RANDBETWEEN|bottom, top|A random whole number between two numbers
RANK|number, ref, [order]|A number's place in a list (the older name)
RANK.AVG|number, ref, [order]|A number's place in a list, ties sharing their average place
RANK.EQ|number, ref, [order]|A number's place in a list, ties sharing the top place
RATE|nper, pmt, pv, [fv], [type], [guess]|The interest rate per period
RECEIVED|settlement, maturity, investment, discount, [basis]|What a fully invested security pays at maturity
REDUCE|[initial_value], array, lambda|An array brought down to one value by a LAMBDA
REPLACE|old_text, start_num, num_chars, new_text|Text with some of its characters replaced
REPT|text, number_times|Text repeated
RIGHT|text, [num_chars]|The last characters of a text
ROMAN|number, [form]|A number as Roman numerals
ROUND|number, num_digits|A number rounded to so many digits
ROUNDDOWN|number, num_digits|A number rounded toward zero
ROUNDUP|number, num_digits|A number rounded away from zero
ROW|[reference]|The row number of a reference
ROWS|array|How many rows an array has
RRI|nper, pv, fv|The interest rate an investment grows at
RSQ|known_y's, known_x's|The square of the Pearson correlation
SCAN|[initial_value], array, lambda|Every step of a LAMBDA running through an array
SEARCH|find_text, within_text, [start_num]|Where one text starts in another (capitals don't count; wildcards)
SEC|number|The secant of an angle
SECH|number|The hyperbolic secant
SECOND|serial_number|The second of a time
SEQUENCE|rows, [columns], [start], [step]|A list of numbers in order
SERIESSUM|x, n, m, coefficients|The sum of a power series
SIGN|number|1, 0 or -1, by a number's sign
SIN|number|The sine of an angle
SINH|number|The hyperbolic sine
SKEW|number1, [number2], …|The skewness of a sample
SKEW.P|number1, [number2], …|The skewness of a population
SLN|cost, salvage, life|Straight-line depreciation for a period
SLOPE|known_y's, known_x's|The slope of the trend line
SMALL|array, k|The k-th smallest value
SORT|array, [sort_index], [sort_order], [by_col]|An array sorted
SORTBY|array, by_array1, [sort_order1], [by_array2], [sort_order2], …|An array sorted by other arrays
SQRT|number|The square root
SQRTPI|number|The square root of a number times pi
STANDARDIZE|x, mean, standard_dev|A value as standard deviations from the mean
STDEV|number1, [number2], …|The standard deviation of a sample (the older name)
STDEV.P|number1, [number2], …|The standard deviation of a population
STDEV.S|number1, [number2], …|The standard deviation of a sample
STDEVA|value1, [value2], …|The standard deviation of a sample, text and logicals counted
STDEVP|number1, [number2], …|The standard deviation of a population (the older name)
STDEVPA|value1, [value2], …|The standard deviation of a population, text and logicals counted
STEYX|known_y's, known_x's|The standard error of the predicted y values
SUBSTITUTE|text, old_text, new_text, [instance_num]|Text with words in it replaced by others
SUBTOTAL|function_num, ref1, [ref2], …|A subtotal that can leave out hidden rows
SUM|number1, [number2], …|The numbers added up
SUMIF|range, criteria, [sum_range]|The sum of the cells that meet a condition
SUMIFS|sum_range, criteria_range1, criteria1, [criteria_range2, criteria2], …|The sum of the cells that meet every condition
SUMPRODUCT|array1, [array2], …|The sum of the products of matching values
SUMSQ|number1, [number2], …|The sum of the squares
SUMX2MY2|array_x, array_y|The sum of the differences of the squares
SUMX2PY2|array_x, array_y|The sum of the sums of the squares
SUMXMY2|array_x, array_y|The sum of the squared differences
SWITCH|expression, value1, result1, [default_or_value2, result2], …, [default]|The result for the first value that matches
SYD|cost, salvage, life, per|Sum-of-years' digits depreciation
T|value|Text, or empty text for anything else
T.DIST|x, deg_freedom, cumulative|Student's left-tailed t distribution
T.DIST.2T|x, deg_freedom|The two-tailed t distribution
T.DIST.RT|x, deg_freedom|The right-tailed t distribution
T.INV|probability, deg_freedom|The left-tailed inverse of the t distribution
T.INV.2T|probability, deg_freedom|The two-tailed inverse of the t distribution
T.TEST|array1, array2, tails, type|The probability of a t-test
TAKE|array, rows, [columns]|Rows or columns from the start or end of an array
TAN|number|The tangent of an angle
TANH|number|The hyperbolic tangent
TBILLEQ|settlement, maturity, discount|The bond-equivalent yield of a Treasury bill
TBILLPRICE|settlement, maturity, discount|The price per 100 of a Treasury bill
TBILLYIELD|settlement, maturity, pr|The yield of a Treasury bill
TDIST|x, deg_freedom, tails|The t distribution (the older name)
TEXT|value, format_text|A value as text, in a number format
TEXTAFTER|text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found]|The text after a delimiter
TEXTBEFORE|text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found]|The text before a delimiter
TEXTJOIN|delimiter, ignore_empty, text1, [text2], …|Texts joined with a delimiter between them
TEXTSPLIT|text, col_delimiter, [row_delimiter], [ignore_empty], [match_mode], [pad_with]|Text split into rows and columns
TIME|hour, minute, second|A time from its hour, minute and second
TIMEVALUE|time_text|A time written as text, as a time
TINV|probability, deg_freedom|The two-tailed inverse of the t distribution (the older name)
TOCOL|array, [ignore], [scan_by_column]|An array as one column
TODAY||Today's date
TOROW|array, [ignore], [scan_by_column]|An array as one row
TRANSPOSE|array|An array turned on its side
TREND|known_y's, [known_x's], [new_x's], [const]|Values on the straight-line trend
TRIM|text|Text without the extra spaces
TRIMMEAN|array, percent|The mean without the highest and lowest values
TRUE||The logical value TRUE
TRUNC|number, [num_digits]|A number cut short to so many digits
TTEST|array1, array2, tails, type|The probability of a t-test (the older name)
TYPE|value|What kind of value it is, as a number
UNICHAR|number|The Unicode character with this number
UNICODE|text|The Unicode number of a text's first character
UNIQUE|array, [by_col], [exactly_once]|The values of an array, each once
UPPER|text|Text in capitals
VALUE|text|Text as a number
VAR|number1, [number2], …|The variance of a sample (the older name)
VAR.P|number1, [number2], …|The variance of a population
VAR.S|number1, [number2], …|The variance of a sample
VARA|value1, [value2], …|The variance of a sample, text and logicals counted
VARP|number1, [number2], …|The variance of a population (the older name)
VARPA|value1, [value2], …|The variance of a population, text and logicals counted
VLOOKUP|lookup_value, table_array, col_index_num, [range_lookup]|Finds a value in a table's first column and gives a value from a column to its right
VSTACK|array1, [array2], …|Arrays one above another, as one
WEEKDAY|serial_number, [return_type]|The day of the week, as a number
WEEKNUM|serial_number, [return_type]|The week of the year
WEIBULL|x, alpha, beta, cumulative|The Weibull distribution (the older name)
WEIBULL.DIST|x, alpha, beta, cumulative|The Weibull distribution
WORKDAY|start_date, days, [holidays]|The date so many working days away
WORKDAY.INTL|start_date, days, [weekend], [holidays]|The date so many working days away, the weekend as chosen
XIRR|values, dates, [guess]|The internal rate of return of cash flows on dates
XLOOKUP|lookup_value, lookup_array, return_array, [if_not_found], [match_mode], [search_mode]|Finds a value and gives what's in the same place of another range
XMATCH|lookup_value, lookup_array, [match_mode], [search_mode]|Where a value is in a range
XNPV|rate, values, dates|The net present value of cash flows on dates
XOR|logical1, [logical2], …|TRUE when an odd number of arguments are TRUE
YEAR|serial_number|The year of a date
YEARFRAC|start_date, end_date, [basis]|The part of a year between two dates
YIELD|settlement, maturity, rate, pr, redemption, frequency, [basis]|The yield of a security that pays periodically
YIELDDISC|settlement, maturity, pr, redemption, [basis]|The yearly yield of a discounted security
YIELDMAT|settlement, maturity, issue, rate, pr, [basis]|The yearly yield of a security that pays at maturity
Z.TEST|array, x, [sigma]|The one-tailed probability of a z-test
ZTEST|array, x, [sigma]|The one-tailed probability of a z-test (the older name)`;

export type FnHelp = { name: string; args: string; about: string };
const HELP = new Map<string, FnHelp>();
for (const line of TABLE.split("\n")) { const [name, args, about] = line.split("|"); HELP.set(name, { name, args, about }); }
/** The bare name: Excel's file prefixes for newer functions (_xlfn., _xlws.) taken off, in capitals. */
const bare = (name: string) => name.toUpperCase().replace(/^(_XLFN\.|_XLWS\.)+/, "");
/** A function's syntax and what it gives (undefined for a name the table doesn't have). */
export const fnHelp = (name: string): FnHelp | undefined => HELP.get(bare(name));
export const helpNames = () => [...HELP.keys()];

/** A syntax line's arguments as Excel shows them, each with how many arguments it stands for: one, a group in
 *  brackets (two of SUMIFS' criteria_range2, criteria2), or the rest ("…", the group before it again). */
export function argParts(args: string): { text: string; n: number }[] {
  const out: { text: string; n: number }[] = [];
  let depth = 0, cur = "";
  for (const ch of args) {
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === "," && depth === 0) { out.push(part(cur)); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(part(cur));
  return out;
}
const part = (s: string) => {
  const text = s.trim(), inner = /^\[(.*)\]$/.exec(text)?.[1];
  // a bracketed group stands for as many arguments as it lists (a "…" inside it: as many as come)
  return { text, n: inner === undefined ? (text === "…" ? Infinity : 1) : inner.includes("…") ? Infinity : inner.split(",").filter((x) => x.trim()).length };
};
/** Which of a syntax line's parts the argument at `index` (from 0) is: past them all, the "…" (or the last). */
export function argPart(args: string, index: number): number {
  const parts = argParts(args);
  let at = 0;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].text === "…") return i;
    if (index < at + parts[i].n) return i;
    at += parts[i].n;
  }
  return parts.length - 1;
}
/** Whether the value at `index` (from 0) is an optional one of its own ([if_not_found], [pad_with]): written but left
 *  empty, it's taken as left out (gate review). Not a value of a required part (empty there is 0, "" or FALSE), nor of
 *  a part that repeats (SUM(1,,2) adds an empty value as 0). */
export function optionalAt(name: string, index: number): boolean {
  const h = fnHelp(name);
  if (!h) return false;
  const parts = argParts(h.args), k = argPart(h.args, index), p = parts[k];
  return !!p && p.text.startsWith("[") && p.n === 1 && parts[k + 1]?.text !== "…";
}
/** How many values a function takes between its brackets, [fewest, most] (most 255, Excel's limit for any function);
 *  undefined for a name the table doesn't have (a LAMBDA in the Name Manager, a function this engine doesn't know).
 *  Not every count between is one it takes: `takes` says (COUNTIFS' criteria come in pairs). */
export function arityOf(name: string): [number, number] | undefined {
  const sh = shapeOf(name);
  if (!sh) return undefined;
  const most = sh.repeat ? 255 : sh.required + sh.optional.reduce((a, g) => a + g, 0);
  return [sh.required, Math.min(255, most)];
}
/** A syntax line's shape: the values it needs, its optional groups (each all or none: COUNTIFS' [criteria_range2,
 *  criteria2] two at a time, XLOOKUP's [if_not_found] one), and how many the "…" adds each time it repeats the group
 *  before it (0: no "…"). Read from Microsoft's syntax line for each function, where a bracketed group is optional as a
 *  whole and "…" means more of the same; MS-XLSX's formula grammar leaves a function's own count to the function. */
type Shape = { required: number; optional: number[]; repeat: number };
const SHAPES = new Map<string, Shape | null>();
function shapeOf(name: string): Shape | undefined {
  const key = bare(name);
  let sh = SHAPES.get(key);
  if (sh === undefined) {
    const h = HELP.get(key);
    if (!h) sh = null;
    else {
      const parts = argParts(h.args), out: Shape = { required: 0, optional: [], repeat: 0 };
      parts.forEach((p, i) => {
        if (p.text === "…") { const before = parts[i - 1]; out.repeat = before && Number.isFinite(before.n) ? before.n : 1; return; }
        if (!p.text.startsWith("[")) { out.required++; return; }
        if (Number.isFinite(p.n)) out.optional.push(p.n);
        else out.repeat = out.repeat || 1; // a group with "…" inside: as many as come
      });
      sh = out;
    }
    SHAPES.set(key, sh);
  }
  return sh ?? undefined;
}
/** Whether a function takes `n` values between its brackets, by its shape (the values it needs, each optional group
 *  all or none, the "…" repeating the group before it; 255 at most). undefined for a name the table doesn't have. */
export function takes(name: string, n: number): boolean | undefined {
  const sh = shapeOf(name);
  if (!sh) return undefined;
  if (n > 255) return false;
  let sums = [0];
  for (const g of sh.optional) sums = [...new Set([...sums, ...sums.map((x) => x + g)])];
  return sums.some((x) => { const left = n - sh.required - x; return left === 0 || (sh.repeat > 0 && left > 0 && left % sh.repeat === 0); });
}
/** What a function takes, in words for the person typing it ("3 values", "2 to 4 values", "2, 4, 6 or more values"
 *  when they come in pairs). */
export function takesText(name: string): string | undefined {
  const t = arityOf(name);
  if (!t) return undefined;
  const [lo, hi] = t, some: number[] = [];
  for (let n = lo; n <= hi && some.length < 3; n++) if (takes(name, n)) some.push(n);
  const every = Array.from({ length: Math.min(hi, lo + 12) - lo + 1 }, (_, i) => lo + i).every((n) => takes(name, n));
  if (lo === hi) return lo ? `${lo} value${lo === 1 ? "" : "s"}` : "nothing";
  if (every) return hi === 255 ? `${lo} or more values` : `${lo} to ${hi} values`;
  return `${some.join(", ")} or more values`;
}
