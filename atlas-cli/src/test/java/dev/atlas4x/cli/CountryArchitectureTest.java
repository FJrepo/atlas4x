package dev.atlas4x.cli;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;

import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import org.junit.jupiter.api.Test;

class CountryArchitectureTest {

    @Test
    void productionCodeUsesTheCountryContract() {
        String implementations = "dev.atlas4x.cli.countries..";
        var production = new ClassFileImporter().withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("dev.atlas4x");
        noClasses().that().resideOutsideOfPackage(implementations)
                .should().dependOnClassesThat().resideInAPackage(implementations)
                .because("generic code discovers country modules through the service provider contract")
                .check(production);
    }
}
